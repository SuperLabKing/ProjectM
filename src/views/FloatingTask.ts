import { setIcon, type App, type WorkspaceLeaf } from 'obsidian'
import { t } from '@dotpm/core'
import { renderGlyph } from '@dotpm/ui'

const widthKey = 'projectmaster-floating-width'

/** Only style the dedicated native tab group. MarkdownView retains its editor, events and file ownership. */
export class FloatingTask {
  private readonly observer: ResizeObserver
  private readonly bar: HTMLElement
  private readonly grip: HTMLElement
  private readonly title: HTMLElement
  private readonly abort = new AbortController()
  private frame?: number
  private wide = false
  private ratio: number
  private animation?: Animation
  private closing = false

  static open(app: App, owner: HTMLElement, leaf: WorkspaceLeaf, close: (action?: 'markdown') => void) {
    // A fresh leaf is not attached until the file opens. Its tab group already
    // exists, so position that first to keep the table at its original width.
    const parent = leaf.parent as { containerEl?: HTMLElement }
    const group = leaf.view.containerEl.closest<HTMLElement>('.workspace-tabs') ?? parent.containerEl
    const source = owner.closest<HTMLElement>('.workspace-tabs')
    if (!group?.matches('.workspace-tabs') || !source || group === source || group.parentElement !== source.parentElement ||
      group.querySelectorAll('.workspace-leaf').length > 1) return
    return new FloatingTask(app, owner, group, close)
  }

  private constructor(app: App, private owner: HTMLElement, private group: HTMLElement, close: (action?: 'markdown') => void) {
    const stored = app.loadLocalStorage(widthKey)
    this.ratio = typeof stored === 'number' && stored >= .25 && stored <= .95 ? stored : .66
    group.addClass('pm-float-group')
    const bar = this.bar = group.createDiv('pm-float-bar')
    group.prepend(bar)
    setIcon(bar.createSpan('pm-float-icon'), 'folder')
    this.title = bar.createSpan('pm-float-path')
    const note = bar.createEl('button', { cls: 'pm-open-markdown', attr: { 'aria-label': t('taskEditor.openAsNote') } })
    setIcon(note, 'file-text')
    note.onclick = () => close('markdown')
    const exit = bar.createEl('button', { attr: { 'aria-label': t('common.close') } })
    setIcon(exit, 'x')
    exit.onclick = () => close()
    const grip = this.grip = group.createDiv({ cls: 'pm-float-grip', attr: {
      role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': t('taskEditor.resizePanel')
    } })
    const resize = (ratio: number) => {
      this.wide = false
      this.ratio = Math.max(.25, Math.min(.95, ratio))
      this.scheduleLayout()
    }
    grip.ondblclick = () => { this.wide = !this.wide; this.layout() }
    let drag: { right: number; width: number; offset: number; start: number } | undefined
    grip.onpointerdown = e => {
      if (e.button !== 0) return
      e.preventDefault()
      const area = this.bounds()
      if (!area.width) return
      drag = { right: area.right - 9, width: area.width, offset: e.clientX - group.getBoundingClientRect().left, start: e.clientX }
      grip.setPointerCapture(e.pointerId)
    }
    grip.onpointermove = e => {
      if (drag && grip.hasPointerCapture(e.pointerId) && Math.abs(e.clientX - drag.start) > 2)
        resize((drag.right - e.clientX + drag.offset) / drag.width)
    }
    grip.onlostpointercapture = () => {
      drag = undefined
      app.saveLocalStorage(widthKey, this.ratio)
    }
    grip.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); this.wide = !this.wide; this.layout(); return }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      resize(this.ratio + (e.key === 'ArrowLeft' ? .03 : -.03))
      app.saveLocalStorage(widthKey, this.ratio)
    }
    group.addEventListener('keydown', e => {
      const properties = group.querySelector<HTMLButtonElement>('.pm-float-toggle[aria-expanded="true"]')
      if (e.key === 'Escape' && properties && !e.isComposing) {
        if (group.ownerDocument.querySelector('.pm-pop,.menu,.suggestion-container,.modal-container')) return
        properties.click()
        properties.focus()
        e.preventDefault()
        return
      }
      if (e.key === 'Escape' && group.querySelector('.pm-experiment-nav[open]')) {
        group.querySelector('details.pm-experiment-nav')?.removeAttribute('open')
        e.preventDefault()
        return
      }
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing ||
          group.ownerDocument.querySelector('.modal-container,.suggestion-container,.menu,.popover,.cm-tooltip-autocomplete,.cm-panels .cm-search') ||
          group.ownerDocument.getSelection()?.isCollapsed === false) return
      e.preventDefault()
      close()
    }, { capture: true, signal: this.abort.signal })
    this.observer = new ResizeObserver(() => this.scheduleLayout())
    this.observer.observe(owner)
    this.observer.observe(group.parentElement!)
    const main = owner.querySelector('.pm-project-task-main')
    if (main) this.observer.observe(main)
    this.layout()
    this.animate(false)
  }

  private bounds() {
    return (this.owner.querySelector('.pm-project-task-main') ?? this.owner).getBoundingClientRect()
  }

  update(content: HTMLElement, path?: string[], icon?: string) {
    if (path) {
      const glyph = this.bar.querySelector<HTMLElement>('.pm-float-icon')!
      glyph.empty()
      renderGlyph(glyph, { icon: icon || 'folder' })
      this.title.empty()
      path.forEach((text, i) => {
        const part = this.title.createSpan()
        if (i) setIcon(part.createSpan(), 'chevron-right')
        part.createSpan({ text })
      })
    }
    const valid = this.group.isConnected && this.group.contains(content) &&
      this.group.querySelectorAll('.workspace-leaf').length === 1 &&
      this.owner.closest('.workspace-tabs')?.parentElement === this.group.parentElement
    if (valid) this.scheduleLayout()
    return valid
  }

  private scheduleLayout() {
    if (this.frame !== undefined) return
    this.frame = this.group.win.requestAnimationFrame(() => {
      this.frame = undefined
      this.layout()
    })
  }

  private layout() {
    const parent = this.group.parentElement
    if (!parent) return
    const area = this.bounds()
    const rect = parent.getBoundingClientRect()
    this.group.toggleClass('pm-float-away', !area.width || !area.height)
    if (!area.width || !area.height) return
    const title = this.owner.querySelector('.pm-task-title-header')?.getBoundingClientRect()
    const keep = this.wide ? 64 : Math.min(300, Math.max(200, (title?.left ?? area.left) - area.left + 175))
    const min = Math.min(340, Math.max(0, area.width - 18))
    const max = Math.max(min, area.width - keep - 9)
    const width = Math.max(min, Math.min(max, area.width * (this.wide ? .91 : this.ratio)))
    for (const [key, value] of Object.entries({ width, height: area.height - 18, right: rect.right - area.right + 9, top: area.top - rect.top + 9 })) {
      const prop = '--pm-float-' + key
      const px = Math.round(value) + 'px'
      if (this.group.style.getPropertyValue(prop) !== px) this.group.style.setProperty(prop, px)
    }
    this.grip.setAttribute('aria-valuenow', String(Math.round(width / area.width * 100)))
    const label = t(this.wide ? 'taskEditor.restorePanelWidth' : 'taskEditor.expandPanel')
    this.grip.title = t('taskEditor.resizePanel') + ' · ' + label + ' (Enter)'
  }

  private animate(out: boolean) {
    this.animation?.cancel()
    if (this.group.ownerDocument.hidden || this.group.win.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const frames = [{ transform: 'translateX(calc(100% + 44px))' }, { transform: 'translateX(0)' }]
    return this.animation = this.group.animate(out ? frames.reverse() : frames,
      { duration: out ? 270 : 330, easing: out ? 'cubic-bezier(.45,.04,.7,.4)' : 'cubic-bezier(.2,.76,.23,1)' })
  }

  async leave() {
    if (this.closing) return
    this.closing = true
    const animation = this.animate(true)
    if (animation) {
      animation.effect?.updateTiming({ fill: 'forwards' })
      // Backgrounding a window can suspend the animation timeline during close.
      const timer = this.group.win.setTimeout(() => animation.cancel(), 360)
      await animation.finished.catch(() => {})
      this.group.win.clearTimeout(timer)
    }
    this.closing = false
  }

  cancelLeave() {
    this.animation?.cancel()
  }

  destroy() {
    if (this.frame !== undefined) this.group.win.cancelAnimationFrame(this.frame)
    this.observer.disconnect()
    this.abort.abort()
    this.animation?.cancel()
    this.bar.remove()
    this.grip.remove()
    this.group.removeClass('pm-float-group', 'pm-float-away')
    for (const key of ['width', 'height', 'right', 'top']) this.group.style.removeProperty('--pm-float-' + key)
  }
}
