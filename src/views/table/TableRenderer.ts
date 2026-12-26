import { attachExperimentToggle, expandedExperiments, renderExperimentRow, type ExperimentRow } from './ExperimentRows'
import type PMPlugin from '#main'
import {
  type TaskQuery,
  type SortKey,
  type SortRule,
  MAX_SORT_RULES,
  type LineBorders,
  type PriorityConfig,
  type PriorityIconSet,
  type StatusConfig,
  type FlatTask,
  type ViewFields,
  SORT_KEYS,
  tidyFields,
  viewFieldLabel,
  flattenTasks,
  findTaskById,
  LINKED_ROW_PREFIX,
  planTaskRowMove,
  applyTaskFilterFlat,
  isQueryActive,
  t
} from '@dotpm/core'
import { personKeyer, type ProjectScope } from '#store'
import { renderAddButton, childTreeGuides, compareTasks } from '@dotpm/ui'
import { openTaskModal } from '#ui/ModalFactory'
import { openAddTask } from '../addTask'
import { renderTaskRow, updateSelectedRow, updateSelectAllCheckbox } from './TableRow'
import { attachColumnResize } from './TableColumns'
import { taskColumns } from './TaskColumnLayout'
import { attachColumnAlignment, syncTableCellAlignment } from './TableColumnAlignment'
import { TreeRowDrag, type TreeDrop } from '../TreeRowDrag'
import { assignGroup, saveProjectGroups } from '#store/ProjectTaskGroups'
import {
  groupDropLabel,
  isGroupRow,
  groupOf,
  groupRows,
  groupsFor,
  moveGroupRows,
  openGroupEditor,
  renderGroupRow
} from './ProjectTaskGroups'

/** A display row plus what the tree connectors need to know about its siblings. */
export interface TableTreeRow extends FlatTask {
  /** One entry per indent column: does an ancestor at that column still have rows below it. */
  guides: boolean[]
  isLastChild: boolean
}

export interface TableState {
  sort: SortRule[]
  query: TaskQuery
  selectedTaskId: string | null
  selectedTaskIds: Set<string>
  selectedLinkedRowIds: Set<string>
  lastCheckedTaskId: string | null
  tableBody: HTMLElement | null
  wrapper: HTMLElement | null
  /** Display list after filter/sort/collapse. Drives the virtual window and selection. */
  visibleRows: TableTreeRow[]
  displayTaskIds: string[]
  displayRowIndices: Map<string, number>
  /** An estimate until the painted rows are measured. */
  rowHeight: number
  calibrating: boolean
  resizeObserver: ResizeObserver | null
  /** Bounds of the rendered window into visibleRows. -1 forces a repaint. */
  windowStart: number
  windowEnd: number
  renderWindow: (() => void) | null
  runningWorkTimes: Map<HTMLElement, () => boolean>
  rowDrag?: TreeRowDrag
  appendUnrenderedColumnCells?: (body: HTMLTableSectionElement, column: string) => void
  renderLinkedRow?: (row: TableTreeRow, measureColumn?: string) => HTMLTableRowElement | undefined
  windowLength: number
}

export interface TableContext {
  container: HTMLElement
  scope: ProjectScope
  plugin: PMPlugin
  /** Resolved once per render pass. */
  statuses: StatusConfig[]
  priorities: PriorityConfig[]
  priorityIcons: PriorityIconSet
  showSubtreeConnections: boolean
  lineBorders: LineBorders
  collapsedIds: ReadonlySet<string>
  /** The field ids the table shows, in order, and the view's fields their widths come from. */
  columns: string[]
  manualOrder: boolean
  fields: ViewFields
  state: TableState
  onRefresh: () => Promise<void>
  onSelectionChange: () => void
  onBulkDelete: () => void
  onSortChange: () => void
  /** A column was resized. */
  onFieldsChange: () => void
}

export function renderTable(ctx: TableContext): void {
  if (ctx.scope.spec.kind === 'project') {
    const actions = ctx.container.createDiv('pm-task-group-actions')
    renderAddButton(actions, t('taskGroups.add'), () => openGroupEditor(ctx))
  }
  const wrapper = ctx.container.createDiv('pm-table-wrapper')
  ctx.state.wrapper = wrapper
  let scrollScheduled = false
  wrapper.addEventListener('scroll', () => {
    if (scrollScheduled) return
    scrollScheduled = true
    window.requestAnimationFrame(() => {
      scrollScheduled = false
      if (ctx.state.rowDrag?.isPreviewing()) return
      // Rebuilding the tbody nudges scrollTop near the edges, firing another scroll
      // event; repainting only on a real move stops that feeding back forever.
      const { start, end } = computeWindow(ctx.state)
      if (start === ctx.state.windowStart && end === ctx.state.windowEnd) return
      ctx.state.renderWindow?.()
    })
  })
  const table = wrapper.createEl('table', { cls: 'pm-table pm-task-table' })
  const layout = taskColumns(table, wrapper, ctx.columns, ctx.fields)
  ctx.state.rowDrag =
    ctx.manualOrder || groupsFor(ctx).length > 0
      ? new TreeRowDrag(
          (sources, target, position) => {
            const label = groupDropLabel(ctx, sources, target, position)
            if (label) return { parent: null, changesParent: false, label }
            if (isGroupRow(target) || sources.some(isGroupRow)) return null
            return ctx.manualOrder ? taskRowDrop(ctx, sources, target, position) : null
          },
          (sources, target, position) =>
            isGroupRow(target) || sources.some(isGroupRow)
              ? moveGroupRows(ctx, sources, target, position)
              : moveTaskRows(ctx, sources, target, position),
          (id) => {
            const selected = new Set([...ctx.state.selectedTaskIds, ...ctx.state.selectedLinkedRowIds])
            return selected.has(id) ? [...selected] : [id]
          }
        )
      : undefined

  const thead = table.createEl('thead')
  const hrow = thead.createEl('tr')
  hrow.createEl('th', { cls: 'pm-table-cell-number', attr: { scope: 'col', 'aria-label': t('table.rowNumber') } })

  const selectAllTh = hrow.createEl('th', { cls: 'pm-table-cell-select' })
  const selectAllCb = selectAllTh.createEl('input', { type: 'checkbox', cls: 'pm-select-all-checkbox' })
  selectAllCb.addEventListener('change', () => {
    const ids = getVisibleTaskIds(ctx.state)
    if (selectAllCb.checked) {
      for (const id of ids) ctx.state.selectedTaskIds.add(id)
    } else {
      ctx.state.selectedTaskIds.clear()
    }
    updateSelectCheckboxes(ctx.state)
    ctx.onSelectionChange()
  })

  hrow.createEl('th')
  const sortableHeaders: { key: SortKey; th: HTMLElement }[] = []
  const paintSortIndicators = () => {
    for (const { key, th } of sortableHeaders) {
      th.querySelector('.pm-sort-indicator')?.remove()
      const { sort } = ctx.state
      const rank = sort.findIndex((rule) => rule.key === key)
      if (rank < 0) continue
      const indicator = th.createSpan({
        text: sort[rank].dir === 'asc' ? ' \u2191' : ' \u2193',
        cls: 'pm-sort-indicator'
      })
      if (sort.length > 1) indicator.createEl('sup', { text: String(rank + 1) })
    }
  }

  const customFields = ctx.scope.customFields()
  for (const id of ctx.columns) {
    const label = viewFieldLabel(id, customFields)
    const th = hrow.createEl('th')
    if (id === 'title') th.addClass('pm-task-title-header')
    const key = ctx.manualOrder ? undefined : SORT_KEYS.find((k) => k === id)
    if (key) {
      th.addClass('pm-table-th-sortable')
      th.setAttribute('role', 'button')
      th.setAttribute('aria-label', `Sort by ${label}`)
      th.createSpan({ text: label })
      sortableHeaders.push({ key, th })
      th.addEventListener('click', (e) => {
        const { sort } = ctx.state
        const at = sort.findIndex((rule) => rule.key === key)
        if (e.shiftKey) {
          if (at >= 0) sort[at] = { key, dir: sort[at].dir === 'asc' ? 'desc' : 'asc' }
          else if (sort.length < MAX_SORT_RULES) sort.push({ key, dir: 'asc' })
        } else {
          const dir = at === 0 && sort[0].dir === 'asc' ? 'desc' : 'asc'
          const rest = sort.filter((rule, i) => i > 0 && rule.key !== key)
          sort.splice(0, sort.length, { key, dir }, ...rest)
        }
        paintSortIndicators()
        refreshTableBody(ctx)
        ctx.onSortChange()
      })
    } else {
      th.setText(label)
    }
    attachColumnAlignment(th, id, ctx.plugin, ctx.scope.key)
    const fitReadsBody = id === 'time' || (id === 'progress' && ctx.plugin.editingEnhancements?.usesChecklistProgress())
    attachColumnResize(
      th,
      table,
      id,
      (width) => layout.preview(id, width),
      () => {
        const list = (ctx.fields.table ??= { visible: [...ctx.columns] })
        list.widths = { ...list.widths, ...layout.commit() }
        tidyFields(ctx.fields, ctx.scope.fieldCatalog())
        calibrateRowHeight(ctx)
        ctx.onFieldsChange()
      },
      (body) => ctx.state.appendUnrenderedColumnCells?.(body, id),
      fitReadsBody ? async () => {
        const tasks = groupRows(ctx.state.visibleRows, ctx).flatMap((row) =>
          'task' in row && !row.task.id.startsWith(LINKED_ROW_PREFIX) ? [row.task] : []
        )
        for (let start = 0; start < tasks.length; start += 16) {
          await Promise.all(tasks.slice(start, start + 16).map((task) => ctx.plugin.store.loadTaskBody(task)))
        }
      } : undefined
    )
  }
  paintSortIndicators()

  // Actions column, which must stay last.
  hrow.createEl('th')

  ctx.state.tableBody = table.createEl('tbody')
  fillTableBody(ctx)

  void remeasureOnceFontsLoad(ctx)

  ctx.state.resizeObserver?.disconnect()
  let viewportHeight = wrapper.clientHeight
  let bodyHeight = ctx.state.tableBody.getBoundingClientRect().height
  // Changing column widths can wrap a title and resize the observed body.
  // Batch those writes outside the ResizeObserver delivery cycle.
  let pending = false
  const reflow = () => {
    pending = false
    if (!wrapper.isConnected || ctx.state.wrapper !== wrapper || ctx.state.rowDrag?.isPreviewing()) return
    layout.reflow()
    const nextViewportHeight = wrapper.clientHeight
    const nextBodyHeight = ctx.state.tableBody?.getBoundingClientRect().height ?? 0
    if (nextViewportHeight === viewportHeight && nextBodyHeight === bodyHeight) return
    viewportHeight = nextViewportHeight
    bodyHeight = nextBodyHeight
    const before = ctx.state.rowHeight
    calibrateRowHeight(ctx)
    if (ctx.state.rowHeight !== before) return
    const { start, end } = computeWindow(ctx.state)
    if (start === ctx.state.windowStart && end === ctx.state.windowEnd) return
    ctx.state.renderWindow?.()
  }
  ctx.state.resizeObserver = new ResizeObserver(() => {
    if (pending) return
    pending = true
    wrapper.win.requestAnimationFrame(reflow)
  })
  ctx.state.resizeObserver.observe(wrapper)
  ctx.state.resizeObserver.observe(ctx.state.tableBody)
}

function taskRowDrop(ctx: TableContext, sources: string[], target: string, position: TreeDrop) {
  const owner = (id: string) =>
    id.startsWith(LINKED_ROW_PREFIX)
      ? ctx.scope.spec.kind === 'project'
        ? ctx.scope.primary
        : null
      : ctx.scope.projectOf(id)
  const project = owner(target)
  if (!project || sources.some((id) => owner(id) !== project)) return null
  const targetGroup = groupOf(ctx, target)
  const crossesGroups = groupsFor(ctx).length > 0 && sources.some((id) => groupOf(ctx, id) !== targetGroup)
  if (crossesGroups && position !== 'inside') return null
  const plan = planTaskRowMove(project, sources, target, position)
  if (!plan) return null
  const parent = plan.parentId
  const linked = parent?.startsWith(LINKED_ROW_PREFIX)
    ? project.linkedNotes?.find((note) => note.id === parent.slice(LINKED_ROW_PREFIX.length))
    : undefined
  const linkPath = linked?.note.slice(2, -2).split('|')[0]
  const parentTitle = linkPath
    ? (ctx.plugin.app.metadataCache.getFirstLinkpathDest(linkPath, project.filePath)?.basename ??
      linkPath.split('/').at(-1)?.replace(/\.md$/i, ''))
    : parent
      ? project.taskIndex.get(parent)?.task.title
      : undefined
  return { project, parent, parentTitle, changesParent: plan.changesParent, crossesGroups, targetGroup }
}

async function moveTaskRows(ctx: TableContext, sources: string[], target: string, position: TreeDrop): Promise<void> {
  const { plugin } = ctx
  const drop = taskRowDrop(ctx, sources, target, position)
  if (!drop) return
  const { project, parent, crossesGroups, targetGroup } = drop
  if (!(await plugin.store.moveTaskRows(project, sources, target, position))) return
  const collapsed = plugin.settings.collapsedTasks[project.filePath]
  const expandParent = parent && collapsed?.includes(parent)
  if (expandParent) {
    plugin.settings.collapsedTasks[project.filePath] = collapsed.filter((id) => id !== parent)
  }
  let moved: Set<string> | undefined
  if (crossesGroups) {
    const directChildren = new Set([
      ...(project.taskIndex.get(target)?.task.subtasks.map((task) => task.id) ?? []),
      ...(project.linkedNotes ?? [])
        .filter((note) => note.parentId === target)
        .map((note) => LINKED_ROW_PREFIX + note.id),
      ...((project.linkedNotes ?? []).find((note) => LINKED_ROW_PREFIX + note.id === target)?.childTaskIds ?? [])
    ])
    moved = new Set(sources.filter((id) => directChildren.has(id)))
  }
  if (moved?.size) {
    const ids = moved
    await saveProjectGroups(plugin, project, (groups) => assignGroup(groups, ids, targetGroup ?? null))
  } else if (expandParent) {
    await plugin.saveSettings()
  }
  await ctx.onRefresh()
}

export function refreshTableBody(ctx: TableContext): void {
  if (ctx.state.tableBody) {
    fillTableBody(ctx)
  }
}

function fillTableBody(ctx: TableContext): void {
  const tbody = ctx.state.tableBody
  if (!tbody) return

  // Set here rather than at build time: a settings change refills the body without
  // rebuilding the table around it.
  ctx.state.wrapper?.setAttr('data-borders', ctx.lineBorders)

  let flat = flattenTasks(ctx.scope.tasks(), ctx.collapsedIds)
  const hasActiveFilter = isQueryActive(ctx.state.query)
  flat = applyTaskFilterFlat(flat, ctx.state.query, ctx.scope.filterContext(personKeyer(ctx.plugin.app)))

  const filteredIds = new Set(flat.map((f) => f.task.id))

  // Group by parentId once, O(N), promoting orphans whose parent was filtered out.
  const childrenByParent = new Map<string | null, FlatTask[]>()
  for (const f of flat) {
    let bucket: string | null
    if (f.parentId === null) {
      bucket = null
    } else if (hasActiveFilter && !filteredIds.has(f.parentId)) {
      bucket = null
    } else {
      bucket = f.parentId
    }
    let list = childrenByParent.get(bucket)
    if (!list) {
      list = []
      childrenByParent.set(bucket, list)
    }
    list.push(f)
  }
  if (!ctx.manualOrder) {
    for (const list of childrenByParent.values()) {
      list.sort((a, b) => compareTasks(a.task, b.task, ctx.state.sort, ctx.statuses, ctx.priorities))
    }
  }

  const sorted: TableTreeRow[] = []
  const addWithChildren = (parentId: string | null, trail: boolean[]) => {
    const items = childrenByParent.get(parentId)
    if (!items) return
    items.forEach((item, i) => {
      const isLastChild = i === items.length - 1
      sorted.push({ ...item, guides: padGuides(trail, item.depth), isLastChild })
      addWithChildren(item.task.id, childTreeGuides(trail, isLastChild))
    })
  }
  addWithChildren(null, [])

  // When filtering, show all matches regardless of collapsed parent.
  ctx.state.visibleRows = hasActiveFilter ? sorted : sorted.filter((f) => f.visible)
  ctx.state.renderWindow = () => renderWindowRows(ctx)
  // The data changed, so repaint even if the window bounds happen to match.
  ctx.state.windowStart = -1
  ctx.state.windowEnd = -1
  renderWindowRows(ctx)
}

/**
 * Rows keep their original tree depth for indentation, but a filter can promote a task
 * whose parent was filtered out to the top of the display list. Padding to `depth` keeps
 * the connectors under the title they belong to and leaves the promoted gap blank.
 */
function padGuides(trail: boolean[], depth: number): boolean[] {
  if (trail.length >= depth) return trail.slice(0, depth)
  return [...Array.from<boolean>({ length: depth - trail.length }).fill(false), ...trail]
}

const ROW_OVERSCAN = 8
export const ROW_HEIGHT_ESTIMATE = 36

/** The [start, end) slice of visibleRows to render at the current scroll position. */
function computeWindow(state: TableState): { start: number; end: number } {
  const wrapper = state.wrapper
  if (!wrapper) return { start: 0, end: state.windowLength }
  const thead = wrapper.querySelector('thead')
  const headerHeight = thead instanceof HTMLElement ? thead.offsetHeight : 0
  const scrollTop = Math.max(0, wrapper.scrollTop - headerHeight)
  const viewHeight = wrapper.clientHeight || 600

  let start = Math.floor(scrollTop / state.rowHeight) - ROW_OVERSCAN
  if (start < 0) start = 0
  let end = Math.ceil((scrollTop + viewHeight) / state.rowHeight) + ROW_OVERSCAN
  if (end > state.windowLength) end = state.windowLength
  return { start, end }
}

/** Renders the viewport rows only, bracketed by spacers that keep the scrollbar honest. */
function renderWindowRows(ctx: TableContext): void {
  const { state } = ctx
  const tbody = state.tableBody
  if (!tbody) return

  const grouped = groupRows(state.visibleRows, ctx)
  const rows: (typeof grouped[number] | ExperimentRow)[] = []
  for (const row of grouped) {
    rows.push(row)
    if ('task' in row) rows.push(...expandedExperiments(ctx, row.task))
  }
  const rowNumbers: number[] = []
  let number = 0
  state.displayTaskIds = []
  state.displayRowIndices.clear()
  rows.forEach((row, index) => {
    if ('section' in row) return
    if (!('task' in row)) {
      number = 0
      return
    }
    rowNumbers[index] = ++number
    if (!row.task.id.startsWith(LINKED_ROW_PREFIX)) {
      state.displayTaskIds.push(row.task.id)
      state.displayRowIndices.set(row.task.id, index)
    }
  })
  state.windowLength = rows.length
  const colCount = ctx.columns.length + 4
  const { start, end } = computeWindow(state)
  state.windowStart = start
  state.windowEnd = end

  // Linked rows supply their renderer only during this pass. Keep it together with
  // the actual filtered and grouped rows so fitting does not need to scroll the view.
  const renderLinked = state.renderLinkedRow
  state.appendUnrenderedColumnCells = (body, column) => {
    for (const [index, row] of rows.entries()) {
      if (!('task' in row)) continue
      // Work time and progress can still be loading when a fit is requested.
      if (column !== 'time' && column !== 'progress' && index >= start && index < end) continue
      if (row.task.id.startsWith(LINKED_ROW_PREFIX)) {
        const element = renderLinked?.(row, column)
        const cell = element?.cells[2]
        if (element && cell) {
          element.replaceChildren(cell)
          body.append(element)
        }
      } else {
        renderTaskRow(body, row, ctx, column)
      }
    }
  }

  tbody.empty()
  state.runningWorkTimes.clear()
  if (start > 0) spacerRow(tbody, colCount, start * state.rowHeight)
  for (let i = start; i < end; i++) {
    const row = rows[i]
    if ('section' in row) {
      renderExperimentRow(tbody, ctx, row)
      continue
    }
    if (!('task' in row)) {
      renderGroupRow(tbody, row, ctx, colCount)
      continue
    }
    const linked = row.task.id.startsWith(LINKED_ROW_PREFIX)
    const element = linked ? state.renderLinkedRow?.(row) : renderTaskRow(tbody, row, ctx)
    if (!element) continue
    element.dataset.pmFoldRow = row.task.id
    const cell = element.insertCell(0)
    cell.className = 'pm-table-cell-number'
    cell.textContent = String(rowNumbers[i])
    if (linked) tbody.append(element)
    else attachExperimentToggle(ctx, element, row.task)
  }
  if (end < rows.length) spacerRow(tbody, colCount, (rows.length - end) * state.rowHeight)

  const addRow = tbody.createEl('tr', { cls: 'pm-table-add-row' })
  const addCell = addRow.createEl('td', { attr: { colspan: String(colCount) } })
  renderAddButton(addCell, t('task.add'), (e) => {
    openAddTask(ctx.plugin, ctx.scope, { event: e, onSave: () => ctx.onRefresh() })
  })

  const table = tbody.closest('table')
  if (table) syncTableCellAlignment(table)
  calibrateRowHeight(ctx)
}

/** Recheck row metrics once the final fonts are ready. */
async function remeasureOnceFontsLoad(ctx: TableContext): Promise<void> {
  await activeDocument.fonts.ready
  if (ctx.state.tableBody?.isConnected) calibrateRowHeight(ctx)
}

function calibrateRowHeight(ctx: TableContext): void {
  const { state } = ctx
  const tbody = state.tableBody
  if (state.calibrating || state.rowDrag?.isPreviewing() || !tbody) return

  const rows = Array.from(tbody.querySelectorAll<HTMLElement>('tr[data-task-id]'))
  if (!rows.length) return
  const measured = rows.reduce((total, row) => total + row.offsetHeight, 0) / rows.length
  if (measured <= 0 || Math.abs(measured - state.rowHeight) <= 1) return

  state.rowHeight = measured
  if (state.windowStart === 0 && state.windowEnd === state.windowLength && computeWindow(state).end === state.windowEnd) return
  state.calibrating = true
  renderWindowRows(ctx)
  state.calibrating = false
}

function spacerRow(tbody: HTMLElement, colCount: number, height: number): void {
  const tr = tbody.createEl('tr', { cls: 'pm-table-spacer' })
  const td = tr.createEl('td', { attr: { colspan: String(colCount) } })
  td.setCssStyles({ height: `${height}px` })
}

export function updateSelectCheckboxes(state: TableState): void {
  if (!state.tableBody) return
  const rows = state.tableBody.querySelectorAll('tr[data-task-id]')
  for (const row of Array.from(rows)) {
    const id = (row as HTMLElement).dataset.taskId
    if (id === undefined) continue
    const cb = row.querySelector('.pm-select-checkbox')
    if (cb) (cb as HTMLInputElement).checked = state.selectedTaskIds.has(id)
  }
  updateSelectAllCheckbox(state)
}

export function handleTableKeyDown(e: KeyboardEvent, ctx: TableContext): void {
  const active = activeDocument.activeElement
  const isInput =
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLElement && active.contentEditable === 'true')
  if (e.defaultPrevented || active?.closest('.pm-task-group-row, .pm-task-group-actions, .pm-table-resize')) return

  if (e.key === 'Escape') {
    if (isInput) {
      active.blur()
      return
    }
    if (ctx.state.selectedTaskIds.size > 0 || ctx.state.selectedLinkedRowIds.size > 0) {
      ctx.state.selectedTaskIds.clear()
      ctx.state.selectedLinkedRowIds.clear()
      updateSelectCheckboxes(ctx.state)
      ctx.onSelectionChange()
      return
    }
    ctx.state.selectedTaskId = null
    updateSelectedRow(ctx.state)
    return
  }

  if (isInput) return

  const rows = getVisibleTaskIds(ctx.state)
  if (!rows.length) return

  switch (e.key) {
    case 'ArrowDown':
    case 'j': {
      e.preventDefault()
      const idx = ctx.state.selectedTaskId ? rows.indexOf(ctx.state.selectedTaskId) : -1
      const next = Math.min(idx + 1, rows.length - 1)
      ctx.state.selectedTaskId = rows[next]
      updateSelectedRow(ctx.state)
      break
    }
    case 'ArrowUp':
    case 'k': {
      e.preventDefault()
      const idx = ctx.state.selectedTaskId ? rows.indexOf(ctx.state.selectedTaskId) : rows.length
      const prev = Math.max(idx - 1, 0)
      ctx.state.selectedTaskId = rows[prev]
      updateSelectedRow(ctx.state)
      break
    }
    case 'Enter':
    case 'e': {
      if (!ctx.state.selectedTaskId) return
      e.preventDefault()
      const owner = ctx.scope.projectOf(ctx.state.selectedTaskId)
      const task = owner ? findTaskById(owner, ctx.state.selectedTaskId) : null
      if (owner && task) {
        openTaskModal(ctx.plugin, owner, {
          task,
          onSave: async () => {
            await ctx.onRefresh()
          }
        })
      }
      break
    }
    case 'Delete':
    case 'Backspace': {
      e.preventDefault()
      if (ctx.state.selectedTaskIds.size > 0) {
        ctx.onBulkDelete()
        break
      }
      if (!ctx.state.selectedTaskId) return
      const id = ctx.state.selectedTaskId
      const currentIdx = rows.indexOf(id)
      const nextIdx = currentIdx < rows.length - 1 ? currentIdx + 1 : currentIdx - 1
      ctx.state.selectedTaskId = nextIdx >= 0 ? rows[nextIdx] : null
      void deleteTask(id, ctx)
      break
    }
  }
}

export function getVisibleTaskIds(state: TableState): string[] {
  return state.displayTaskIds
}

async function deleteTask(id: string, ctx: TableContext): Promise<void> {
  const owner = ctx.scope.projectOf(id)
  if (!owner) return
  await ctx.plugin.store.deleteTask(owner, id)
  await ctx.onRefresh()
}
