import { Notice, setIcon } from 'obsidian'
import { CustomFieldCell, safeAsync } from '@dotpm/ui'
import { t, type Project, type Task } from '@dotpm/core'
import { timelineChecklist } from '../gantt/timelineDates'
import { experimentSections, type ExperimentSection } from '../../experimentSections'
import type { ProjectView } from '../ProjectView'
import type { TableContext, TableState } from './TableRenderer'

type Entry = { revision: string; sections: ExperimentSection[]; expanded: boolean }
const queued = new WeakSet<TableState>()
const cache = new WeakMap<TableState, Map<string, Entry>>()
export type ExperimentRow = { section: ExperimentSection; owner: Task }

export function addExperiment(ctx: TableContext, task: Task, project: Project) {
  const view = ctx.plugin.app.workspace.getLeavesOfType('pm-project')
    .find(l => l.view.containerEl.contains(ctx.container))?.view as ProjectView | undefined
  const added = () => {
    cache.get(ctx.state)?.delete(task.id)
    ctx.state.renderWindow?.()
  }
  if (!view?.openNativeTaskDetails(project, task, ctx.onRefresh, undefined, added))
    new Notice(t('workHistory.invalidExperiment'))
}

// Reuse the editor's debounced outline parse without rebuilding the table on each edit.
export function syncExperimentPurposes(state: TableState, taskId: string, sections: ExperimentSection[]) {
  const entry = cache.get(state)?.get(taskId)
  if (!entry?.sections.length || !sections.length) return
  const purposes = new Map(sections.map(section => [section.id, section.purpose]))
  for (const section of entry.sections) {
    const purpose = purposes.get(section.id)
    if (purpose !== undefined) section.purpose = purpose
  }
  if (!entry.expanded || !state.tableBody) return
  for (const row of state.tableBody.querySelectorAll<HTMLElement>('.pm-exp-row')) {
    if (row.dataset.experimentOwner !== taskId) continue
    const purpose = purposes.get(row.dataset.experiment ?? '')
    const cell = row.querySelector<HTMLElement>('.pm-table-cell--summary')
    if (purpose === undefined || !cell || cell.title === purpose) continue
    cell.querySelector('.pm-cf-value')?.setText(purpose || '—')
    if (purpose) cell.title = purpose
    else cell.removeAttribute('title')
  }
}

export function expandedExperiments(ctx: TableContext, task: Task): ExperimentRow[] {
  const entry = cache.get(ctx.state)?.get(task.id)
  return entry?.expanded ? entry.sections.map(section => ({ section, owner: task })) : []
}

export function attachExperimentToggle(ctx: TableContext, row: HTMLElement, task: Task) {
  const { vault, metadataCache } = ctx.plugin.app
  const file = task.filePath && vault.getFileByPath(task.filePath)
  if (!file) return
  const entries = cache.get(ctx.state) ?? new Map<string, Entry>()
  cache.set(ctx.state, entries)
  const old = entries.get(task.id)
  const revision = file.path + ':' + file.stat.mtime + ':' + file.stat.size
  if (old?.revision !== revision) {
    const meta = metadataCache.getFileCache(file)
    if (!old && meta && !meta.headings?.some(h => h.level === 2)) return
    const entry: Entry = { revision, expanded: old?.expanded ?? true, sections: [] }
    entries.set(task.id, entry)
    void (old ? vault.read(file) : vault.cachedRead(file)).then(text => {
      if (entries.get(task.id) !== entry) return
      entry.sections = experimentSections(text)
      if ((!entry.sections.length && !old?.sections.length) || queued.has(ctx.state)) return
      queued.add(ctx.state)
      row.win.requestAnimationFrame(() => {
        queued.delete(ctx.state)
        if (ctx.state.tableBody?.isConnected) ctx.state.renderWindow?.()
      })
    }).catch(() => { if (entries.get(task.id) === entry) entries.delete(task.id) })
    return
  }
  if (!old.sections.length) return
  const cell = row.querySelector<HTMLElement>(task.subtasks.length ? '.pm-table-title-inner' : '.pm-table-cell-expand')
  const title = row.querySelector<HTMLElement>('.pm-task-title-text')
  const label = t('workHistory.experiment') + ' ' + old.sections.length
  const badge = title?.parentElement?.createEl('button', { cls: 'pm-exp-badge', text: label })
  if (badge) title?.after(badge)
  if (!cell) return
  const button = cell.createEl('button', { cls: 'pm-exp-toggle', attr: {
    type: 'button', 'aria-expanded': String(old.expanded), 'aria-label': t('workHistory.experiment') + ' · ' + old.sections.length
  } })
  setIcon(button, old.expanded ? 'chevron-down' : 'chevron-right')
  if (badge) badge.onclick = e => { e.stopPropagation(); button.click() }
  button.onclick = event => {
    event.stopPropagation()
    old.expanded = !old.expanded
    ctx.state.renderWindow?.()
  }
}

export function renderExperimentRow(body: HTMLElement, ctx: TableContext, { section, owner }: ExperimentRow) {
  const row = body.createEl('tr', { cls: 'pm-table-row pm-exp-row' })
  row.dataset.experiment = section.id
  row.dataset.experimentOwner = owner.id
  for (const name of ['number', 'select', 'expand']) row.createEl('td', { cls: 'pm-table-cell-' + name })
  const cell = row.createEl('td', { cls: 'pm-table-cell-title' })
  cell.createSpan({ cls: 'pm-exp-branch' })
  const button = cell.createEl('button', { cls: 'pm-exp-name' })
  setIcon(button.createSpan(), 'flask-conical')
  button.createSpan({ text: section.title })
  // Title is fixed first. Keep the count in the remaining cells, including the actions column.
  const summaryIndex = ctx.columns.indexOf('summary')
  const span = (size: number) => row.createEl('td', { attr: { colspan: String(size) } })
  const before = summaryIndex > 1 ? span(summaryIndex - 1) : undefined
  if (summaryIndex > 0) {
    const { el } = new CustomFieldCell(row, { kind: 'text', text: section.purpose })
    el.addClass('pm-table-cell--summary')
    if (section.purpose) el.title = section.purpose
  }
  const after = span(ctx.columns.length - Math.max(0, summaryIndex))
  const info = before ?? after
  const count = timelineChecklist(section.markdown).filter(check =>
    !(check.hasChildren && check.automatic) && (check.actual.ongoing ? check.actual.start : check.actual.end)
  ).length
  info.createSpan({ cls: 'pm-exp-count', text: t('workHistory.experimentCount', { count }) })
  button.onclick = safeAsync(async e => {
    e.stopPropagation()
    const project = ctx.scope.projectOf(owner.id)
    if (!project || !owner.filePath) return
    const { workspace } = ctx.plugin.app
    const view = workspace.getLeavesOfType('pm-project').find(l => l.view.containerEl.contains(row))?.view as ProjectView | undefined
    if (view?.openNativeTaskDetails(project, owner, ctx.onRefresh, section.id)) return
    await ctx.plugin.openAsMarkdown(owner.filePath, undefined, { eState: { line: section.line } })
  })
}
