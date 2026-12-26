import { experimentSections } from '../../experimentSections'
import { Component, Keymap, MarkdownRenderer, setIcon, setTooltip, type App } from 'obsidian'
import type PMPlugin from '#main'
import { personKeyer, ProjectScope } from '#store'
import {
  applyTaskFilterFlat,
  flattenTasks,
  formatDate,
  formatDateShort,
  locale,
  t,
  Temporal,
  today,
  type TaskQuery
} from '@dotpm/core'
import { safeAsync, type Popover } from '@dotpm/ui'
import { openAgendaItem } from '../../ui/agendaNavigation'
import { renderTimeStatusIcon } from '../../ui/timeStatusIcons'
import type { SubView } from '../SubView'
import { openWorkHistoryCalendar } from './WorkHistoryCalendar'
import { attachWorkHistoryDetailResize } from './WorkHistoryDetailResize'
import { timelineChecklist, timelineNoteChecklist } from './timelineDates'
import {
  checklistHistoryEvents,
  historyDays,
  workHistoryKinds,
  type ChecklistTarget,
  type HistoryEvent,
  type HistorySortOrder,
  type HistorySource
} from './workHistory'

const SORT_ORDER_KEY = 'projectmaster-work-history-sort'

interface OpenReviewDetail {
  anchor: HTMLElement
  event: HistoryEvent
  component?: Component
}

interface NativeTableLayout {
  decorateReadonlyExcerpt?: (
    element: HTMLElement,
    excerpt: { sourcePath: string; source: string; markdown: string; sourceLines: readonly number[] },
    component: Component
  ) => void
}

function findRefreshedDetail(events: readonly HistoryEvent[], previous: HistoryEvent): HistoryEvent | undefined {
  const { target } = previous
  if (!target) return undefined
  const matches = events.filter((event) =>
    event.target?.taskId === target.taskId && event.target.text === target.text &&
    event.day === previous.day && event.time === previous.time && event.kind === previous.kind
  )
  return matches.find((event) => event.target?.line === target.line) ?? (matches.length === 1 ? matches[0] : undefined)
}

const sourceIcons = {
  project: { icon: 'layers', label: 'common.project' },
  subproject: { icon: 'git-branch', label: 'workHistory.subproject' },
  task: { icon: 'clipboard-list', label: 'common.task' },
  subtask: { icon: 'list-checks', label: 'workHistory.subtask' },
  experiment: { icon: 'flask-conical', label: 'workHistory.experiment' },
  'parent-checklist': { icon: 'list-todo', label: 'workHistory.parentChecklist' }
} as const

function weekStart(date: Temporal.PlainDate): Temporal.PlainDate {
  return date.subtract({ days: date.dayOfWeek - 1 })
}

export class WorkHistoryView implements SubView {
  private events: HistoryEvent[] | undefined
  private followedTaskId?: string
  private failed = false
  private request = 0
  private readonly rangeLabel: HTMLElement
  private readonly log: HTMLElement
  private readonly detailReading: HTMLElement
  private readonly detailPane: HTMLElement
  private readonly detailTitle: HTMLElement
  private readonly detailContent: HTMLElement
  private sortOrder: HistorySortOrder
  private calendar?: Popover
  private detail?: OpenReviewDetail
  private selectedDate?: Temporal.PlainDate
  private highlightedElement?: HTMLElement
  private highlightTimer?: number

  constructor(
    host: HTMLElement,
    private scope: ProjectScope,
    private plugin: PMPlugin,
    private query: TaskQuery,
    public weekOffset = 0
  ) {
    this.sortOrder = plugin.app.loadLocalStorage(SORT_ORDER_KEY) === 'asc' ? 'asc' : 'desc'
    const view = host.createDiv('pm-work-history')
    const controls = view.createDiv('pm-wh-toolbar')
    const period = controls.createDiv({
      cls: 'pm-wh-period',
      attr: { role: 'group', 'aria-label': t('projectTimeline.span') }
    })
    this.addPageButton(period, -1)
    const calendarButton = period.createEl('button', {
      cls: 'pm-wh-date-trigger',
      attr: { type: 'button', 'aria-expanded': 'false', 'aria-haspopup': 'dialog', 'aria-label': t('workHistory.pickDate') }
    })
    setIcon(calendarButton.createSpan({ attr: { 'aria-hidden': 'true' } }), 'calendar-days')
    this.rangeLabel = calendarButton.createSpan({ cls: 'pm-wh-window', attr: { 'aria-live': 'polite' } })
    calendarButton.onclick = () => this.toggleCalendar(calendarButton)
    this.addPageButton(period, 1)
    period.createEl('button', {
      text: t('projectTimeline.span.today'),
      attr: { type: 'button', 'data-wh-today': '' }
    }).onclick = () => {
      this.weekOffset = 0
      this.paint()
    }
    const sort = controls.createEl('select', {
      cls: 'dropdown pm-wh-sort',
      attr: { 'aria-label': t('workHistory.sortOrder') }
    })
    sort.createEl('option', { value: 'asc', text: t('workHistory.ascending') })
    sort.createEl('option', { value: 'desc', text: t('workHistory.descending') })
    sort.value = this.sortOrder
    sort.onchange = () => {
      this.sortOrder = sort.value === 'asc' ? 'asc' : 'desc'
      plugin.app.saveLocalStorage(SORT_ORDER_KEY, this.sortOrder)
      this.paint()
    }
    const layout = view.createDiv('pm-wh-layout')
    this.log = layout.createDiv('pm-wh-log')
    this.detailPane = layout.createEl('aside', { cls: 'pm-wh-detail-pane', attr: { hidden: '' } })
    attachWorkHistoryDetailResize(layout, this.detailPane, plugin.app)
    const header = this.detailPane.createDiv('pm-wh-detail-header')
    this.detailTitle = header.createEl('h3')
    const actions = header.createDiv('pm-wh-detail-actions')
    const widen = actions.createEl('button', { cls: 'pm-wh-detail-expand', attr: { type: 'button', 'aria-pressed': 'false' } })
    const widenIcon = widen.createSpan({ attr: { 'aria-hidden': 'true' } })
    const widenLabel = widen.createSpan({ text: t('taskEditor.expandPanel') })
    setIcon(widenIcon, 'maximize-2')
    widen.onclick = () => {
      layout.toggleClass('pm-wh-layout--expanded', !layout.hasClass('pm-wh-layout--expanded'))
      const isExpanded = layout.hasClass('pm-wh-layout--expanded')
      widen.setAttribute('aria-pressed', String(isExpanded))
      setIcon(widenIcon, isExpanded ? 'minimize-2' : 'maximize-2')
      widenLabel.setText(t(isExpanded ? 'taskEditor.restorePanelWidth' : 'taskEditor.expandPanel'))
    }
    const close = actions.createEl('button', { attr: { type: 'button', 'aria-label': t('common.close') } })
    setIcon(close, 'x')
    close.onclick = () => this.closeDetails(true)
    view.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.detail) return
      event.stopPropagation()
      this.closeDetails(true)
    })
    this.detailReading = this.detailPane.createDiv('markdown-reading-view pm-wh-detail-reading')
    const preview = this.detailReading.createDiv('markdown-preview-view markdown-rendered')
    this.detailContent = preview.createDiv('markdown-preview-sizer markdown-preview-section pm-wh-detail-content')
    this.detailContent.addEventListener('click', (event) => this.openDetailLink(event), true)
    this.paint()
  }

  destroy(): void {
    this.request++
    this.calendar?.close()
    this.closeDetails()
    this.clearHighlight()
  }

  async render(trackedTaskId?: string): Promise<void> {
    const request = ++this.request
    try {
      const records = await this.loadEvents(request)
      if (request !== this.request) return
      this.events = records
      this.failed = false
      if (trackedTaskId) this.prepareTrackedWeek(trackedTaskId)
    } catch (error) {
      if (request !== this.request) return
      console.error('[PM] Work history', error)
      this.failed = true
    }
    this.paint(true)
  }

  private prepareTrackedWeek(taskId: string): void {
    this.followedTaskId = taskId
    const base = weekStart(today())
    const first = base.add({ weeks: this.weekOffset }).toString()
    const end = base.add({ weeks: this.weekOffset + 1 }).toString()
    let latest: string | undefined
    for (const record of this.events ?? []) {
      if (record.taskId !== taskId) continue
      if (record.day >= first && record.day < end) return
      if (!latest || record.day > latest) latest = record.day
    }
    if (latest) {
      this.weekOffset = base.until(weekStart(Temporal.PlainDate.from(latest)), { largestUnit: 'weeks' }).weeks
    }
  }

  private syncFollowedRecord(): HTMLElement | null {
    this.log.querySelector('.pm-wh-task-tracked')?.classList.remove('pm-wh-task-tracked')
    if (!this.followedTaskId || this.detail) return null
    const entry = this.log.querySelector<HTMLElement>(`.pm-wh-entry[data-task-id="${CSS.escape(this.followedTaskId)}"]`)
    entry?.classList.add('pm-wh-task-tracked')
    return entry
  }

  private async loadEvents(request: number): Promise<HistoryEvent[]> {
    const { index, store } = this.plugin
    const scope = this.scope
    const { spec } = scope
    const paths =
      spec.kind === 'vault'
        ? index.projectPaths(this.query.filter.showArchived)
        : spec.kind === 'project' || spec.kind === 'subtree'
          ? [
              spec.path,
              ...index
                .descendantRefs(spec.path, index.isArchived(spec.path) || this.query.filter.showArchived)
                .map((ref) => ref.path)
            ]
          : scope.projects.map((project) => project.filePath)
    const result: HistoryEvent[] = []
    for (const path of paths) {
      if (request !== this.request) break
      const project = scope.projects.find((item) => item.filePath === path) ?? (await store.loadProjectByPath(path))
      if (!project || request !== this.request) continue
      const local = new ProjectScope({ kind: 'project', path }, [project], store)
      const projectSource: HistorySource[] = index.ancestorRefs(path).map(({ title }, i) => ({
        title,
        level: i === 0 ? 'project' : 'subproject'
      }))
      projectSource.push({ title: project.title, level: projectSource.length ? 'subproject' : 'project' })
      const flattened = flattenTasks(project.tasks)
      const taskById = new Map(flattened.map((row) => [row.task.id, row]))
      const rows = applyTaskFilterFlat(flattened, this.query, local.filterContext(personKeyer(this.plugin.app)))
      // Keep vault reads bounded even when a project contains many note bodies.
      for (let index = 0; index < rows.length && request === this.request; index += 12) {
        const batch = await Promise.all(
          rows.slice(index, index + 12).map(async ({ task, parentId }) => {
            const ancestors: HistorySource[] = []
            for (let parent = parentId ? taskById.get(parentId) : undefined; parent;
                parent = parent.parentId ? taskById.get(parent.parentId) : undefined) {
              ancestors.unshift({ title: parent.task.title, level: parent.parentId ? 'subtask' : 'task' })
            }
            const source: HistorySource[] = [
              ...projectSource,
              ...ancestors,
              { title: task.title, level: parentId ? 'subtask' : 'task' }
            ]
            const { vault } = this.plugin.app
            const file = task.filePath ? vault.getFileByPath(task.filePath) : null
            const markdown = file ? await vault.cachedRead(file).catch(() => undefined) : undefined
            if (file && markdown !== undefined) {
              return checklistHistoryEvents(timelineNoteChecklist(markdown), source, { path: file.path, taskId: task.id }, file.path, experimentSections(markdown))
                .map((event) => ({ ...event, taskId: task.id, projectPath: path }))
            }
            await store.loadTaskBody(task)
            return checklistHistoryEvents(timelineChecklist(task.description), source, undefined, path)
              .map((event) => ({ ...event, taskId: task.id, projectPath: path }))
          })
        )
        for (const events of batch) result.push(...events)
      }
    }
    return result
  }

  private addPageButton(period: HTMLElement, offset: -1 | 1): void {
    const label = t(offset < 0 ? 'workHistory.previousWeek' : 'workHistory.nextWeek')
    const button = period.createEl('button', {
      attr: { type: 'button', 'aria-label': label, title: label, 'data-wh-step': String(offset) }
    })
    setIcon(button, offset < 0 ? 'chevron-left' : 'chevron-right')
    button.onclick = () => {
      this.weekOffset += offset
      this.paint()
    }
  }

  private paint(keepDetail = false): void {
    const current = today()
    const start = weekStart(current).add({ weeks: this.weekOffset })
    const end = start.add({ weeks: 1 })
    const first = start.toString()
    this.rangeLabel.setText(formatDateShort(first) + ' – ' + formatDateShort(end.subtract({ days: 1 }).toString()))
    this.clearHighlight()
    const days = !this.failed && this.events ? historyDays(this.events, first, end.toString(), this.sortOrder) : undefined
    const detail = this.detail
    const refreshed = detail && keepDetail && days
      ? findRefreshedDetail(days.get(detail.event.day) ?? [], detail.event)
      : undefined
    if (!refreshed) this.closeDetails()
    this.log.empty()
    if (!days) {
      this.empty(this.failed ? t('common.somethingWentWrong') : t('projectTimeline.loading'))
      return
    }
    if (!days.size) this.empty(t('workHistory.emptyActual'))
    const weekday = new Intl.DateTimeFormat(locale(), { weekday: 'short', timeZone: 'UTC' })
    for (const [day, events] of days) {
      const section = this.log.createEl('section', { cls: 'pm-wh-day', attr: { 'data-history-date': day } })
      const header = section.createEl('header')
      const heading = header.createEl('h3')
      heading.createEl('time', { text: formatDateShort(day), attr: { datetime: day } })
      if (day === current.toString()) heading.createSpan({ cls: 'pm-wh-today', text: t('gantt.today') })
      header.createSpan({ cls: 'pm-wh-weekday', text: weekday.format(new Date(day + 'T00:00:00Z')) })
      const list = section.createEl('ul', { cls: 'pm-wh-items' })
      for (const event of events) {
        const anchor = this.renderEvent(list, event)
        if (event === refreshed && detail && anchor) {
          const previous = detail.event.details
          const section = detail.event.experiment
          detail.anchor = anchor
          detail.event = event
          anchor.setAttribute('aria-expanded', 'true')
          if (section?.ordinal !== event.experiment?.ordinal || section?.markdown !== event.experiment?.markdown || section?.line !== event.experiment?.line || !event.details || previous?.markdown !== event.details.markdown ||
            previous?.sourcePath !== event.details.sourcePath ||
            previous?.sourceLines?.join() !== event.details.sourceLines?.join()) {
            void this.renderDetails(detail)
          }
        }
      }
    }
    this.syncFollowedRecord()
  }

  private empty(text: string): void {
    this.log.createDiv({ cls: 'pm-wh-empty', text, attr: { role: 'status' } })
  }

  private renderEvent(list: HTMLElement, event: HistoryEvent): HTMLElement {
    const row = list.createEl('li', { cls: 'pm-wh-entry', attr: { 'data-history-kind': event.kind } })
    row.style.setProperty('--pm-review-status-text', `var(--pm-time-${event.kind}-text)`)
    const { target } = event
    if (event.taskId) row.dataset.taskId = event.taskId
    if (event.projectPath) row.dataset.taskProjectPath = event.projectPath
    const time = row.createDiv('pm-wh-time')
    time.createSpan({ cls: 'pm-wh-time-value', text: event.time ?? t('workHistory.dateOnly') })
    const body = row.createDiv('pm-wh-event-body')
    const kind = workHistoryKinds[event.kind]
    const status = t(kind.label)
    const badge = body.createSpan({ cls: 'pm-wh-kind', attr: { role: 'img', 'aria-label': status } })
    badge.style.setProperty('--pm-review-status', `var(--pm-time-${event.kind})`)
    badge.style.setProperty('--pm-review-status-ink', `var(--pm-time-${event.kind}-ink)`)
    renderTimeStatusIcon(badge, event.kind)
    setTooltip(badge, status)
    const content = body.createDiv()
    const title = content.createDiv('pm-wh-title')
    const anchor = title.createEl('button', {
      cls: 'pm-wh-text-button pm-wh-detail-trigger',
      text: event.title,
      attr: { type: 'button', 'aria-expanded': 'false' }
    })
    setTooltip(anchor, t('workHistory.checklistDetails'))
    anchor.onclick = safeAsync(() => this.toggleDetails(anchor, event))
    if (target) {
      const open = title.createEl('button', {
        cls: 'pm-wh-source-jump',
        attr: { type: 'button', 'aria-label': t('workHistory.openChecklist') }
      })
      setIcon(open, 'external-link')
      setTooltip(open, t('workHistory.openChecklist'))
      open.onclick = safeAsync(() => {
        this.closeDetails()
        return this.openChecklist(target)
      })
    }
    this.renderSource(content, event.source)
    if (event.firstStart) {
      const { day, time } = event.firstStart
      const format = day.slice(0, 4) === event.day.slice(0, 4) ? formatDateShort : formatDate
      const display = day === event.day ? time ?? t('workHistory.dateOnly') : [format(day), time].filter(Boolean).join(' ')
      content.createDiv({ cls: 'pm-wh-start-time', text: t('workHistory.startedAt', { time: display }) })
    }
    return anchor
  }

  private async toggleDetails(anchor: HTMLElement, event: HistoryEvent): Promise<void> {
    this.followedTaskId = undefined
    this.syncFollowedRecord()
    if (this.detail?.anchor === anchor) {
      this.closeDetails()
      return
    }
    this.calendar?.close()
    const previous = this.detail
    previous?.anchor.setAttribute('aria-expanded', 'false')
    previous?.component?.unload()
    const detail: OpenReviewDetail = { anchor, event }
    this.detail = detail
    anchor.setAttribute('aria-expanded', 'true')
    this.detailTitle.setText(event.title)
    this.detailPane.setAttribute('aria-label', event.title)
    this.detailPane.hidden = false
    this.detailReading.scrollTo(0, 0)
    await this.renderDetails(detail)
  }

  private closeDetails(restoreFocus = false): void {
    const detail = this.detail
    if (!detail) return
    this.detail = undefined
    detail.component?.unload()
    detail.anchor.setAttribute('aria-expanded', 'false')
    this.detailPane.hidden = true
    this.detailContent.empty()
    if (restoreFocus) detail.anchor.focus({ preventScroll: true })
  }

  private openDetailLink(event: MouseEvent): void {
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest('input[type="checkbox"]')) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    const link = target.closest<HTMLAnchorElement>('a.internal-link')
    const href = link?.getAttribute('data-href') ?? link?.getAttribute('href')
    const details = this.detail?.event.experiment ? { sourcePath: this.detail.event.target?.path ?? ''} : this.detail?.event.details
    if (!href || !details) return
    event.preventDefault()
    event.stopImmediatePropagation()
    safeAsync(() => this.plugin.app.workspace.openLinkText(href, details.sourcePath, Keymap.isModEvent(event)))()
  }

  private async renderDetails(detail: OpenReviewDetail): Promise<void> {
    detail.component?.unload()
    const content = this.detailContent
    content.empty()
    const { experiment, source, checklistText, target } = detail.event
    this.detailTitle.setText(experiment?.title ?? detail.event.title)
    const details = experiment && target
      ? { markdown: experiment.markdown, sourcePath: target.path, sourceLines: experiment.sourceLines }
      : detail.event.details
    if (!details) {
      detail.component = undefined
      const summary = content.createEl('dl', { cls: 'pm-wh-detail-summary' })
      const task = source.filter((part) => part.level === 'task' || part.level === 'subtask').at(-1)
      if (task) {
        summary.createEl('dt', { text: t('workHistory.owningTask') })
        summary.createEl('dd', { text: task.title })
      }
      summary.createEl('dt', { text: t('workHistory.originalChecklist') })
      summary.createEl('dd', {
        cls: 'pm-wh-detail-checklist-text',
        text: checklistText.replace(/[ \t]*%%dotpm-clock:[^\r\n]*?%%/g, '').trim()
      })
      return
    }
    const component = new Component()
    component.load()
    detail.component = component
    const markdown = content.createDiv()
    try {
      let text = details.markdown
      const marker = 'pm-' + crypto.randomUUID()
      if (experiment && target) {
        const index = experiment.sourceLines.indexOf(target.line)
        const lines = text.split('\n')
        if (index >= 0) lines[index] = lines[index].replace(/^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s+)/, '$1<span data-pm-focus="' + marker + '"></span>')
        lines[0] = ''
        text = lines.join('\n')
      }
      await MarkdownRenderer.render(this.plugin.app, text, markdown, details.sourcePath, component)
      if (this.detail !== detail || detail.component !== component) return
      const anchor = markdown.querySelector('[data-pm-focus="' + marker + '"]')
      const item = anchor?.closest('li')
      anchor?.remove()
      if (item) {
        item.addClass('pm-exp-highlight')
        this.detailReading.win.requestAnimationFrame(() => {
          if (this.detail !== detail || detail.component !== component) return
          const pane = this.detailReading.getBoundingClientRect()
          const top = item.getBoundingClientRect().top
          if (top < pane.top || top + 36 > pane.bottom) this.detailReading.scrollTop += top - pane.top - pane.height / 3
        })
      }
      for (const checkbox of markdown.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) checkbox.disabled = true
      for (const table of markdown.querySelectorAll('table')) {
        if (table.closest('.table-wrapper, .markdown-embed, .internal-embed') || table.parentElement?.closest('table')) continue
        const wrapper = markdown.ownerDocument.createElement('div')
        wrapper.className = 'table-wrapper pm-wh-detail-table'
        table.before(wrapper)
        wrapper.append(table)
      }
    } catch (error) {
      if (this.detail !== detail || detail.component !== component) return
      console.error('[PM] Review details', error)
      content.setText(t('common.somethingWentWrong'))
      return
    }
    const { app } = this.plugin
    const registry = (app as App & { plugins?: { getPlugin?: (id: string) => NativeTableLayout | undefined } }).plugins
    const tables = registry?.getPlugin?.('native-table-layout')
    if (!tables?.decorateReadonlyExcerpt || !details.sourceLines || !markdown.querySelector('table')) return
    const file = app.vault.getFileByPath(details.sourcePath)
    if (!file) return
    try {
      const source = await app.vault.cachedRead(file)
      if (this.detail !== detail || detail.component !== component) return
      tables.decorateReadonlyExcerpt(markdown, { ...details, sourceLines: details.sourceLines, source }, component)
    } catch (error) {
      console.warn('[PM] Review table layout', error)
    }
  }

  private toggleCalendar(anchor: HTMLElement): void {
    if (this.calendar?.isOpen) {
      this.calendar.close()
      return
    }
    const current = today()
    const first = weekStart(current).add({ weeks: this.weekOffset })
    const selected = this.selectedDate && weekStart(this.selectedDate).equals(first)
      ? this.selectedDate
      : this.weekOffset === 0 ? current : first
    const days = new Set(this.events?.map((event) => event.day))
    this.calendar = openWorkHistoryCalendar(anchor, selected, days, (day) => this.jumpToDate(day), () => {
      this.calendar = undefined
    })
  }

  private jumpToDate(day: Temporal.PlainDate): void {
    this.selectedDate = day
    this.showWeekOf(day)
    const date = day.toString()
    const section = this.log.querySelector<HTMLElement>(`[data-history-date="${date}"]`)
    if (section) this.highlight(section, 'start')
    else if (this.events && !this.failed) this.plugin.showNotice(t('workHistory.noRecordsOnDate', { date: formatDateShort(date) }))
  }

  private showWeekOf(day: Temporal.PlainDate): void {
    const offset = weekStart(today()).until(weekStart(day), { largestUnit: 'weeks' }).weeks
    if (offset === this.weekOffset) return
    this.weekOffset = offset
    this.paint()
  }

  private highlight(element: HTMLElement, block: ScrollLogicalPosition): void {
    this.clearHighlight()
    this.highlightedElement = element
    element.addClass('pm-wh-jump-target')
    const reduceMotion = element.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches
    element.scrollIntoView({ block, behavior: reduceMotion ? 'instant' : 'smooth' })
    this.highlightTimer = window.setTimeout(() => this.clearHighlight(), 1400)
  }

  private clearHighlight(): void {
    window.clearTimeout(this.highlightTimer)
    this.highlightTimer = undefined
    this.highlightedElement?.removeClass('pm-wh-jump-target')
    this.highlightedElement = undefined
  }

  private async openChecklist(target: ChecklistTarget): Promise<void> {
    const { vault } = this.plugin.app
    const path = this.plugin.index.task(target.taskId)?.path ?? target.path
    const file = vault.getFileByPath(path)
    const markdown = file ? await vault.cachedRead(file).catch(() => undefined) : undefined
    if (markdown !== undefined) {
      const matches = timelineNoteChecklist(markdown).filter((entry) => entry.text === target.text)
      const entry = matches.find((entry) => entry.line === target.line) ?? (matches.length === 1 ? matches[0] : undefined)
      if (entry) {
        await openAgendaItem(this.plugin, { path, line: entry.line }, { cursorAtEnd: true })
        return
      }
    }
    this.plugin.showNotice(t('agenda.itemMissing'))
  }
  private renderSource(parent: HTMLElement, path: readonly HistorySource[]): void {
    if (!path.length) return
    const source = parent.createDiv('pm-wh-source')
    for (const [i, step] of path.entries()) {
      const part = source.createSpan({ cls: 'pm-wh-source-part' })
      if (i) part.createSpan({ text: '›', attr: { 'aria-hidden': 'true' } })
      const { icon, label } = sourceIcons[step.level]
      const iconEl = part.createSpan({ cls: 'pm-wh-source-icon', attr: { role: 'img', 'aria-label': t(label) } })
      setIcon(iconEl, icon)
      setTooltip(iconEl, t(label))
      part.createSpan({ cls: 'pm-wh-source-name', text: step.title })
    }
  }
}
