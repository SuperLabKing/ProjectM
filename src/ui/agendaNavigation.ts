
import { MarkdownView } from 'obsidian'
import type PMPlugin from '#main'
import { t } from '@dotpm/core'
import { safeAsync } from '@dotpm/ui'
import type { AgendaItem } from '../views/agendaEntries'
import { openTaskByPath } from './ModalFactory'
import type { WindowSource } from './agendaWindowCapture'
import { AgendaFloatWindow, watchAgendaFocus } from './agendaFloatWindow'
import { glassProperties, glassValue } from './agendaGlass'
import { AgendaRefraction } from './agendaRefraction'
import { createAgendaNoticeCard, createAgendaStackControls, showDelayChoices, type DelayAction, type AgendaCardDetails } from './agendaNoticeCard'

type AgendaTarget = Pick<AgendaItem, 'path' | 'line' | 'reminderId'>

export async function openAgendaItem(
  plugin: PMPlugin,
  item: AgendaTarget,
  { cursorAtEnd = false }: { cursorAtEnd?: boolean } = {}
): Promise<void> {
  const { vault, workspace } = plugin.app
  if (item.line === undefined) {
    const taskId = item.reminderId?.startsWith('task:') ? item.reminderId.slice(5) : undefined
    const path = (taskId && plugin.index.task(taskId)?.path) || item.path
    if (vault.getFileByPath(path)) await openTaskByPath(plugin, path)
    else plugin.showNotice(t('agenda.itemMissing'))
    return
  }
  const file = vault.getFileByPath(item.path)
  if (!file) {
    plugin.showNotice(t('agenda.itemMissing'))
    return
  }
  const line = item.reminderId ? await plugin.agendaSource.findChecklistLine(file, item.reminderId) : item.line
  const leaf = workspace.getLeaf('tab')
  await plugin.openAsMarkdown(file.path, leaf)
  if (line !== undefined && leaf.view instanceof MarkdownView) {
    const state = leaf.getViewState()
    if (state.state?.mode !== 'source') {
      await leaf.setViewState({ ...state, state: { ...state.state, mode: 'source' } })
    }
  }
  await workspace.revealLeaf(leaf)
  if (line === undefined || !(leaf.view instanceof MarkdownView)) return
  const editor = leaf.view.editor
  const row = Math.min(line, editor.lastLine())
  const position = { line: row, ch: cursorAtEnd ? editor.getLine(row).length : 0 }
  editor.setCursor(position)
  editor.scrollIntoView({ from: position, to: position }, true)
}

const POSITION_KEY = 'dotpm-agenda-notice-position'
type NoticePosition = { x: number; y: number }
type NoticeActions = {
  open: () => void; confirm: () => void
  postpone?: (minutes?: number, now?: number) => void; cancel?: () => void; details?: AgendaCardDetails
}
type ScheduleActions = {
  key: string; details: AgendaCardDetails
  confirm: () => Promise<void>; postpone: (minutes?: number, now?: number) => Promise<void>; cancel: () => Promise<void>
}

export class AgendaNotices {
  private readonly mainDocument = document
  private readonly floating: AgendaFloatWindow
  private readonly refractions = new Map<HTMLElement, AgendaRefraction>()
  private desktopPreview?: AgendaFloatWindow
  private stacks = new Map<Document, HTMLElement>()
  private dismissals = new Set<() => void>()
  private pending = new Map<number, () => void>()
  private scheduled = new Map<number, string>()
  private expanded = false
  private stopWatchingFocus?: () => void
  private previews = new Map<Document, () => void>()
  private previewPositions = new WeakMap<Document, NoticePosition>()
  private position: NoticePosition | null = null

  constructor(private plugin: PMPlugin) {
    this.floating = new AgendaFloatWindow(plugin, undefined, {
      toggle: () => this.toggleStack(),
      confirmAll: () => this.dismissNotices([...this.pending.keys()])
    })
    this.floating.setVisible(false)
    const saved = plugin.app.loadLocalStorage(POSITION_KEY) as Partial<NoticePosition> | null
    if (
      typeof saved?.x === 'number' &&
      Number.isFinite(saved.x) &&
      typeof saved.y === 'number' &&
      Number.isFinite(saved.y)
    ) {
      this.position = { x: saved.x, y: saved.y }
    }
  }

  private get style(): string {
    const saved = this.plugin.settings.agendaNoticeStyle
    return saved === 'liquid' || saved === 'frosted' ? saved : 'plain'
  }

  setWindowSource(source?: WindowSource): void {
    this.floating.setWindowSource(source)
  }

  get windowSource(): WindowSource | undefined {
    return this.floating.windowSource
  }

  syncStyle(): void {
    for (const stack of this.stacks.values()) this.applyStyle(stack)
    this.floating.refresh()
    this.desktopPreview?.refresh()
  }

  private applyStyle(stack: HTMLElement): void {
    stack.dataset.noticeStyle = this.style
    for (const card of stack.querySelectorAll<HTMLElement>(':scope > .pm-agenda-notice')) this.applyCardStyle(card)
    for (const [key, value] of Object.entries(glassProperties(this.plugin.settings))) {
      stack.style.setProperty(key, value)
    }
  }

  private applyCardStyle(card: HTMLElement): void {
    const liquid = this.style === 'liquid'
    card.toggleAttribute('data-pm-liquid-glass', liquid)
    const { agendaGlassRefraction } = this.plugin.settings
    const strength = glassValue('agendaGlassRefraction', agendaGlassRefraction)
    const reduceTransparency = card.ownerDocument.defaultView?.matchMedia(
      '(prefers-reduced-transparency: reduce)'
    ).matches
    if (card.hidden || !liquid || !strength || reduceTransparency) {
      this.clearRefraction(card)
      return
    }
    const refraction = this.refractions.get(card) ?? new AgendaRefraction(card)
    this.refractions.set(card, refraction)
    refraction.setStrength(strength)
  }

  private clearRefraction(card: HTMLElement): void {
    this.refractions.get(card)?.destroy()
    this.refractions.delete(card)
  }

  show(item: AgendaTarget, message: string, schedule?: ScheduleActions): void {
    this.stopWatchingFocus ??= watchAgendaFocus((focusedId) => {
      if (
        focusedId !== undefined &&
        (this.floating.ownsWindow(focusedId) || this.desktopPreview?.ownsWindow(focusedId))
      )
        return
      this.floating.setVisible(focusedId === undefined)
    })
    let processing = false
    const apply = (action: () => Promise<void>) => safeAsync(async () => {
      if (processing || !this.pending.has(id)) return
      processing = true
      try {
        await action()
        this.dismissNotices([id])
      } catch (error) {
        this.plugin.showNotice(error instanceof Error ? error.message : t('agenda.reminderActionFailed'))
      } finally {
        processing = false
      }
    })
    const actions: NoticeActions = {
      open: safeAsync(() => openAgendaItem(this.plugin, item)),
      confirm: schedule ? apply(schedule.confirm) : () => this.dismissNotices([id]),
      postpone: schedule && ((minutes, now) => apply(() => schedule.postpone(minutes, now))()),
      cancel: schedule && apply(schedule.cancel),
      details: schedule?.details
    }
    const id = this.floating.show({ message, ...actions })
    this.pending.set(id, this.present(this.mainDocument, message, actions, id) ?? (() => {}))
    if (schedule) this.scheduled.set(id, schedule.key)
    this.syncStack()
  }

  dismissStale(active: ReadonlySet<string>): void {
    const ids = [...this.scheduled].filter(([, key]) => !active.has(key)).map(([id]) => id)
    if (ids.length) this.dismissNotices(ids)
  }

  private dismissNotices(ids: number[]): void {
    const dismissals: (() => void)[] = []
    const exits: Animation[] = []
    const stack = this.stacks.get(this.mainDocument)
    for (const id of ids) {
      const dismiss = this.pending.get(id)
      this.pending.delete(id)
      this.scheduled.delete(id)
      if (!dismiss) continue
      dismissals.push(dismiss)
      const card = stack?.querySelector<HTMLElement>(`[data-notice-id="${id}"]`)
      if (!card) continue
      card.dataset.stackExiting = ''
      card.inert = true
      const exit = this.animateCard(card, true)
      if (exit) exits.push(exit)
    }
    this.floating.removeMany(ids)
    if (!this.pending.size) this.stopFocusTracking()
    const settle = () => {
      const remaining = Array.from(stack?.querySelectorAll<HTMLElement>(
        '.pm-agenda-notice:not([hidden]):not([data-stack-exiting])'
      ) ?? [])
      const previousTop = stack?.getBoundingClientRect().top ?? 0
      const positions = remaining.map(card => card.getBoundingClientRect().top - previousTop)
      for (const dismiss of dismissals) dismiss()
      this.syncStack()
      if (!stack || !this.canAnimate(stack)) return
      remaining.forEach((card, index) => {
        if (card.hidden) return
        card.getAnimations().find(animation => animation.id === 'pm-notice-reflow')?.cancel()
        const shift = positions[index] - (card.getBoundingClientRect().top - stack.getBoundingClientRect().top)
        if (shift) card.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], {
          id: 'pm-notice-reflow', duration: 270, easing: 'cubic-bezier(.32, .64, .24, 1)'
        })
      })
    }
    if (exits.length) this.afterCardMotion(exits, settle)
    else settle()
  }

  private toggleStack(): void {
    this.expanded = !this.expanded
    this.syncStack()
  }

  private canAnimate(node: HTMLElement): boolean {
    return node.isConnected && !node.ownerDocument.hidden &&
      !node.win.matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  private animateCard(card: HTMLElement, leaving: boolean, delay = 0): Animation | undefined {
    const running = card.getAnimations().find(animation => animation.id === 'pm-notice-fold')
    const style = running ? card.win.getComputedStyle(card) : undefined
    const current = style ? { opacity: style.opacity, translate: style.translate } : undefined
    running?.cancel()
    if (card.hidden || !this.canAnimate(card)) return
    card.dataset.stackMotion = ''
    const shown = { opacity: 1, translate: '0 0' }
    const hidden = { opacity: 0, translate: '0 -22px' }
    return card.animate(leaving ? [current ?? shown, hidden] : [current ?? hidden, shown], {
      id: 'pm-notice-fold',
      duration: leaving ? 180 : 300,
      delay,
      fill: leaving ? 'forwards' : 'backwards',
      easing: leaving ? 'cubic-bezier(.4, 0, .55, 1)' : 'cubic-bezier(.32, .64, .24, 1)'
    })
  }

  private afterCardMotion(animations: Animation[], settle: () => void): void {
    // Background tabs may suspend the animation clock while a card is leaving.
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      settle()
    }
    const timer = window.setTimeout(finish, 225)
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      window.clearTimeout(timer)
      finish()
    })
  }

  private fitExpandedStack(stack: HTMLElement, previousTop: number): void {
    if ((this.expanded || stack.querySelector('.pm-delay-options')) && this.position) {
      const viewport = stack.win.innerHeight
      const requested = Math.min(this.position.y, viewport - Math.min(stack.scrollHeight, viewport - 8) - 4)
      stack.style.setProperty('--pm-notice-expanded-y', `${Math.max(4, requested)}px`)
    } else stack.style.removeProperty('--pm-notice-expanded-y')
    stack.getAnimations().find(animation => animation.id === 'pm-notice-stack-position')?.cancel()
    const nextTop = stack.getBoundingClientRect().top
    if (Math.abs(previousTop - nextTop) < 0.5 || !this.canAnimate(stack)) return
    const bottom = stack.win.innerHeight - 4
    // Move the scrollport itself so the extra screen space opens up with the cards.
    stack.animate(
      [previousTop, nextTop].map(top => ({
        top: `${top}px`,
        maxHeight: `${Math.max(0, bottom - top)}px`
      })),
      { id: 'pm-notice-stack-position', duration: 330, easing: 'cubic-bezier(.32, .64, .24, 1)' }
    )
  }

  private syncStack(): void {
    if (this.pending.size <= 1) this.expanded = false
    this.floating.setExpanded(this.expanded)
    const stack = this.stacks.get(this.mainDocument)
    if (!stack) return
    const top = stack.getBoundingClientRect().top
    const cards = [...stack.querySelectorAll<HTMLElement>(
      ':scope > .pm-agenda-notice:not([data-preview]):not([data-stack-exiting])'
    )]
    const collapsed = cards.length > 1 && !this.expanded
    const closing = collapsed && stack.hasAttribute('data-stack-expanded')
    stack.toggleAttribute('data-stack-expanded', this.expanded)
    cards.forEach((card, index) => {
      const hidden = collapsed && index > 0
      if (card.inert !== hidden) {
        card.inert = hidden
        if (hidden) {
          const exit = closing ? this.animateCard(card, true) : undefined
          const finish = () => {
            if (exit?.playState === 'idle' || !card.inert || card.hasAttribute('data-stack-exiting')) return
            card.hidden = true
            exit?.cancel()
            this.applyCardStyle(card)
          }
          if (exit) this.afterCardMotion([exit], finish)
          else finish()
        } else {
          card.hidden = false
          this.animateCard(card, false, Math.min(Math.max(0, index - 1) * 16, 48))
          this.applyCardStyle(card)
        }
      }
      card.toggleAttribute('data-stack-front', collapsed && index === 0)
    })
    const previous = stack.querySelector('.pm-agenda-stack-controls')
    const toggleFocused = previous?.querySelector('.pm-agenda-stack-toggle') === this.mainDocument.activeElement
    if (cards.length <= 1) {
      previous?.remove()
      if (toggleFocused) cards[0]?.querySelector('button')?.focus()
      if (!stack.childElementCount) {
        stack.remove()
        this.stacks.delete(this.mainDocument)
      }
      if (stack.isConnected) this.fitExpandedStack(stack, top)
      return
    }
    const { bar, toggle, confirmAll } = createAgendaStackControls(this.mainDocument, cards.length, this.expanded)
    toggle.addEventListener('click', () => this.toggleStack())
    confirmAll.addEventListener('click', () => this.dismissNotices([...this.pending.keys()]))
    previous?.remove()
    stack.prepend(bar)
    this.fitExpandedStack(stack, top)
    if (toggleFocused) toggle.focus({ preventScroll: true })
  }

  private previewActions(details: AgendaCardDetails, dismiss: () => void): NoticeActions {
    return {
      details, open: dismiss, confirm: dismiss, postpone: dismiss, cancel: dismiss
    }
  }

  preview(doc: Document, details: AgendaCardDetails): void {
    this.previews.get(doc)?.()
    const actions = this.previewActions(details, () => this.previews.get(doc)?.())
    this.present(doc, t('agenda.previewMessage'), actions)
  }

  previewDesktop(details: AgendaCardDetails): void {
    this.desktopPreview?.clear()
    const preview = new AgendaFloatWindow(this.plugin, this.plugin.settings.agendaNoticeEdge ?? 'side')
    this.desktopPreview = preview
    const id = preview.show({
      message: t('agenda.previewMessage'),
      ...this.previewActions(details, () => preview.remove(id)),
      fallback: () => this.plugin.showNotice(t('agenda.desktopPreviewUnavailable'))
    })
  }

  private positionStack(stack: HTMLElement, position: NoticePosition | null): void {
    stack.getAnimations().find(animation => animation.id === 'pm-notice-stack-position')?.cancel()
    stack.style.removeProperty('--pm-notice-expanded-y')
    if (position) {
      stack.dataset.positioned = 'true'
      stack.style.setProperty('--pm-notice-x', `${position.x}px`)
      stack.style.setProperty('--pm-notice-y', `${position.y}px`)
    } else {
      delete stack.dataset.positioned
      stack.style.removeProperty('--pm-notice-x')
      stack.style.removeProperty('--pm-notice-y')
    }
  }

  private savePosition(position: NoticePosition | null): void {
    this.position = position
    this.plugin.app.saveLocalStorage(POSITION_KEY, position)
  }

  private positionFor(doc: Document): NoticePosition | null {
    return doc === this.mainDocument ? this.position : (this.previewPositions.get(doc) ?? null)
  }

  private commitPosition(stack: HTMLElement, position: NoticePosition | null): void {
    const doc = stack.ownerDocument
    if (doc === this.mainDocument) this.savePosition(position)
    else if (position) this.previewPositions.set(doc, position)
    else this.previewPositions.delete(doc)
    this.positionStack(stack, position)
  }

  private attachDrag(header: HTMLElement, stack: HTMLElement): void {
    let drag:
      | { id: number; startX: number; startY: number; origin: NoticePosition; current?: NoticePosition }
      | undefined
    header.title = t('agenda.dragReminder')
    header.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || drag) return
      const { left, top } = stack.getBoundingClientRect()
      header.setPointerCapture(event.pointerId)
      drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, origin: { x: left, y: top } }
    })
    header.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return
      const dx = event.clientX - drag.startX
      const dy = event.clientY - drag.startY
      if (!drag.current && Math.hypot(dx, dy) < 4) return
      drag.current = { x: drag.origin.x + dx, y: drag.origin.y + dy }
      this.positionStack(stack, drag.current)
    })
    header.addEventListener('pointerup', (event) => {
      if (!drag || event.pointerId !== drag.id) return
      if (drag.current) {
        const { left, top } = stack.getBoundingClientRect()
        this.commitPosition(stack, { x: left, y: top })
      }
      drag = undefined
    })
    header.addEventListener('lostpointercapture', () => {
      if (!drag) return
      drag = undefined
      this.positionStack(stack, this.positionFor(stack.ownerDocument))
    })
    header.addEventListener('dblclick', () => this.commitPosition(stack, null))
  }

  private present(
    doc: Document,
    message: string,
    actions?: NoticeActions,
    id?: number
  ): (() => void) | undefined {
    const win = doc.defaultView
    if (!win) return
    let stack = this.stacks.get(doc)
    if (!stack) {
      stack = doc.body.createDiv({ cls: 'pm-agenda-notice-stack', attr: { 'aria-label': t('agenda.title') } })
      this.positionStack(stack, this.positionFor(doc))
      this.stacks.set(doc, stack)
    }
    const host = stack
    this.applyStyle(host)
    const { card, header, open, confirm, postpone, cancel, cancelPrompt, back } = createAgendaNoticeCard(doc, {
      message,
      preview: id === undefined,
      details: actions?.details
    })
    if (id !== undefined) card.dataset.noticeId = String(id)
    if (actions) host.prepend(card)
    else host.append(card)
    this.applyCardStyle(card)
    this.attachDrag(header, host)
    if (actions) {
      open?.addEventListener('click', actions.open)
      postpone?.addEventListener('click', () => actions.postpone?.())
      const expand = (kind?: DelayAction) => {
        const top = host.getBoundingClientRect().top
        showDelayChoices(card, kind, actions.details?.shiftChoices)
        const input = card.querySelector<HTMLInputElement>('.pm-shift-custom input')
        if (input && actions.details) {
          const output = card.querySelector('output')!
          const button = card.querySelector<HTMLButtonElement>('.pm-shift-custom button')!
          const update = () => {
            const plan = actions.details!.customShift(input.value)
            button.disabled = !plan
            output.textContent = plan?.result ?? (input.value.trim() ? t('agenda.shiftInvalid') : '')
            input.setAttribute('aria-invalid', String(!plan && !!input.value.trim()))
            return plan
          }
          const submit = () => {
            const previous = output.textContent
            const plan = update()
            if (plan && previous === plan.result) actions.postpone?.(plan.minutes, plan.now)
          }
          input.oninput = update
          input.onkeydown = event => {
            if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) submit()
          }
          button.onclick = submit
          input.focus({ preventScroll: true })
        }
        this.fitExpandedStack(host, top)
      }
      for (const arrow of card.querySelectorAll<HTMLButtonElement>('.pm-delay-arrow')) {
        arrow.onclick = () => expand(arrow.getAttribute('aria-expanded') === 'true' ? undefined : 'postpone')
      }
      card.addEventListener('click', event => {
        const option = (event.target as Element).closest<HTMLButtonElement>('.pm-delay-option')
        if (option) actions.postpone?.(Number(option.dataset.minutes))
      })
      card.addEventListener('keydown', event => {
        const arrow = card.querySelector<HTMLButtonElement>('.pm-delay-arrow[aria-expanded=true]')
        if (event.key !== 'Escape' || !arrow) return
        event.stopPropagation()
        expand()
        arrow.focus()
      })
      const confirmation = cancel?.parentElement
      const footer = cancelPrompt?.parentElement
      if (confirmation && footer && cancelPrompt && cancel && back) {
        cancelPrompt.addEventListener('click', () => {
          expand()
          footer.hidden = true
          confirmation.hidden = false
          back.focus()
        })
        back.addEventListener('click', () => {
          confirmation.hidden = true
          footer.hidden = false
          cancelPrompt.focus()
        })
      }
    }
    const dismiss = (): void => {
      if (!this.dismissals.delete(dismiss)) return
      win.removeEventListener('pagehide', dismiss)
      this.clearRefraction(card)
      const expanded = card.querySelector('.pm-delay-options')
      card.remove()
      if (expanded && host.childElementCount) this.fitExpandedStack(host, host.getBoundingClientRect().top)
      if (this.previews.get(doc) === dismiss) this.previews.delete(doc)
      if (!host.childElementCount) {
        host.remove()
        this.stacks.delete(doc)
      }
    }
    this.dismissals.add(dismiss)
    if (id === undefined) this.previews.set(doc, dismiss)
    confirm.addEventListener('click', actions?.confirm ?? dismiss)
    win.addEventListener('pagehide', dismiss, { once: true })
    return dismiss
  }

  private stopFocusTracking(): void {
    this.stopWatchingFocus?.()
    this.stopWatchingFocus = undefined
  }

  clear(): void {
    this.stopFocusTracking()
    this.pending.clear()
    this.scheduled.clear()
    this.expanded = false
    this.floating.setExpanded(false)
    this.floating.clear()
    this.floating.setVisible(false)
    this.desktopPreview?.clear()
    this.desktopPreview = undefined
    for (const dismiss of this.dismissals) dismiss()
    for (const stack of this.stacks.values()) stack.remove()
    this.stacks.clear()
  }
}
