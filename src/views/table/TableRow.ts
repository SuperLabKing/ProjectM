import { Menu, type App } from 'obsidian'
import {
  getStatusConfig,
  dueUrgency,
  formatDateLong,
  isTerminalStatus,
  stringifyCustomValue,
  type CustomFieldDef,
  type Project,
  type Task
} from '@dotpm/core'
import {
  safeAsync,
  TaskRow,
  ActionsCell,
  AssigneesCell,
  CustomFieldCell,
  type CustomFieldValue,
  DueDateCell,
  ExpandCell,
  PriorityCell,
  ProjectCell,
  ProgressCell,
  SelectCell,
  StatusCell,
  TitleCell
} from '@dotpm/ui'
import { updateSelectCheckboxes, getVisibleTaskIds, refreshTableBody } from './TableRenderer'
import type { TableContext, TableState, TableTreeRow } from './TableRenderer'
import { openTaskModal } from '#ui/ModalFactory'
import { addExperiment } from './ExperimentRows'
import { buildTaskContextMenu } from '#ui/TaskContextMenu'
import { collapsedTaskIds, toggleCollapsed } from '../collapse'
import { linkedRefs } from '../linkedRefs'
import { animateTableFold } from './animateTableFold'
import { checklistWorkTime } from '../../editing/enhancements.cjs'
import { formatChecklistWorkTime } from '../../editing/checklistWorkTime'

export function renderTaskRow(
  tbody: HTMLElement,
  flat: TableTreeRow,
  ctx: TableContext,
  measureColumn?: string
): HTMLTableRowElement | undefined {
  const { task, depth } = flat
  // One row belongs to one project, so ownership is resolved here and used throughout.
  const project = ctx.scope.projectOf(task.id)
  if (!project) return
  const isDone = isTerminalStatus(task.status, ctx.scope.configOf(task.id).statuses)

  const { el: row } = new TaskRow(tbody, {
    taskId: task.id,
    depth,
    isDone,
    isArchived: !!task.archived,
    isSelected: ctx.state.selectedTaskId === task.id,
    onRowClick: () => {
      ctx.state.selectedTaskId = task.id
      updateSelectedRow(ctx.state)
    }
  })

  if (measureColumn !== undefined) {
    renderTaskCells(row, flat, project, ctx, [measureColumn], true)
    return row
  }

  new SelectCell(row, {
    checked: ctx.state.selectedTaskIds.has(task.id),
    onClick: (e) => {
      const cb = e.target as HTMLInputElement
      const checked = cb.checked
      if (e.shiftKey && ctx.state.lastCheckedTaskId) {
        const ids = getVisibleTaskIds(ctx.state)
        const curIdx = ids.indexOf(task.id)
        const lastIdx = ids.indexOf(ctx.state.lastCheckedTaskId)
        if (curIdx !== -1 && lastIdx !== -1) {
          const [from, to] = curIdx < lastIdx ? [curIdx, lastIdx] : [lastIdx, curIdx]
          for (let i = from; i <= to; i++) {
            if (checked) ctx.state.selectedTaskIds.add(ids[i])
            else ctx.state.selectedTaskIds.delete(ids[i])
          }
          updateSelectCheckboxes(ctx.state)
        }
      } else if (checked) {
        ctx.state.selectedTaskIds.add(task.id)
      } else {
        ctx.state.selectedTaskIds.delete(task.id)
      }
      ctx.state.lastCheckedTaskId = task.id
      ctx.onSelectionChange()
    }
  })

  new ExpandCell(row, {
    hasSubtasks: task.subtasks.length > 0,
    collapsed: ctx.collapsedIds.has(task.id),
    onToggle: safeAsync(async () => {
      const { settings } = ctx.plugin
      const closing = !(settings.collapsedTasks[project.filePath] ?? []).includes(task.id)
      let saved: Promise<void> | undefined
      const animation = animateTableFold(ctx.state.wrapper, ctx.state.tableBody, task.id, closing, () => {
        toggleCollapsed(settings, project, task.id)
        refreshTableBody({ ...ctx, collapsedIds: collapsedTaskIds(settings, ctx.scope.projects) })
        saved = ctx.plugin.saveSettings()
      })
      await Promise.all([animation, saved])
    })
  })

  renderTaskCells(row, flat, project, ctx, ctx.columns)

  const showMenu = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const menu = new Menu()
    buildTaskContextMenu(menu, task, {
      plugin: ctx.plugin, project, onRefresh: ctx.onRefresh,
      onAddExperiment: task.filePath ? () => addExperiment(ctx, task, project) : undefined
    })
    menu.showAtMouseEvent(e)
  }
  row.addEventListener('contextmenu', e => {
    if (!e.defaultPrevented && !(e.target as Element).closest('input, textarea, [contenteditable=true]')) showMenu(e)
  })
  new ActionsCell(row, { onClick: showMenu })
  ctx.state.rowDrag?.attach(row, task.id)
  return row
}

function renderTaskCells(
  row: HTMLElement,
  flat: TableTreeRow,
  project: Project,
  ctx: TableContext,
  columns: string[],
  measuring = false
): void {
  const { task } = flat
  const customFields = ctx.scope.customFields()
  let bodyReady: Promise<void> | undefined
  const loadBody = () => (bodyReady ??= ctx.plugin.store.loadTaskBody(task))
  for (const column of columns) {
    switch (column) {
      case 'title':
        renderTitleCell(row, flat, project, ctx)
        break
      case 'summary': {
        const text = task.summary?.replace(/\s+/g, ' ').trim() ?? ''
        const { el } = new CustomFieldCell(row, { kind: 'text', text })
        el.addClass('pm-table-cell--summary')
        if (text) el.setAttribute('title', text)
        break
      }
      case 'project':
        new ProjectCell(row, {
          title: project.title,
          color: project.color,
          onClick: safeAsync(() => ctx.plugin.router.openProjectLink(project.filePath))
        })
        break
      case 'status':
        new StatusCell(row, {
          task,
          statuses: ctx.statuses,
          onChange: safeAsync(async (status) => {
            await ctx.plugin.store.updateTask(project, task.id, { status })
            await ctx.onRefresh()
          })
        })
        break
      case 'priority':
        new PriorityCell(row, {
          task,
          priorities: ctx.priorities,
          priorityIcons: ctx.priorityIcons,
          onChange: safeAsync(async (priority) => {
            await ctx.plugin.store.updateTask(project, task.id, { priority })
            await ctx.onRefresh()
          })
        })
        break
      case 'assignees':
        new AssigneesCell(row, linkedRefs(ctx.plugin.app, task.assignees, task.filePath ?? project.filePath))
        break
      case 'start':
      case 'completed':
        new CustomFieldCell(row, { kind: 'text', text: formatDateLong(task[column]) })
        break
      case 'due':
        new DueDateCell(row, {
          task,
          urgency: dueUrgency(task, ctx.statuses),
          onSave: async (val) => {
            await ctx.plugin.store.updateTask(project, task.id, { due: val })
            await ctx.plugin.store.scheduleAfterChange(project, task.id)
            await ctx.onRefresh()
          }
        })
        break
      case 'progress': {
        const editing = ctx.plugin.editingEnhancements
        const read = () => editing?.readTaskProgress(task.description, task.filePath) ?? task.progress
        const value = !measuring && task.filePath && editing?.usesChecklistProgress()
          ? loadBody().then(read).catch((error) => {
            console.error('[PM] Failed to read task progress', error)
            return task.progress
          })
          : read()
        new ProgressCell(row, {
          value,
          color: getStatusConfig(ctx.statuses, task.status)?.color ?? 'var(--interactive-accent)',
          onSave: async (progress) => {
            await ctx.plugin.store.updateTask(project, task.id, { progress })
            await ctx.onRefresh()
          }
        })
        break
      }
      case 'time':
        renderWorkTimeCell(row, task, ctx, measuring, loadBody)
        break
      default: {
        const cf = customFields.find((field) => `cf:${field.id}` === column)
        const source = task.filePath ?? project.filePath
        new CustomFieldCell(row, cf ? customFieldValue(ctx.plugin.app, cf, task.customFields[cf.id], source) : EMPTY)
      }
    }
  }

}

function renderWorkTimeCell(
  row: HTMLElement, task: Task, ctx: TableContext, measuring: boolean, loadBody: () => Promise<void>
): void {
  const cell = row.createEl('td', { cls: 'pm-table-cell pm-table-cell-time' })
  if (task.type === 'milestone') return
  const update = () => {
    const { minutes, running } = checklistWorkTime(task.description, ctx.plugin.app.vault)
    const text = formatChecklistWorkTime(minutes)
    if (cell.textContent !== text) cell.setText(text)
    return running
  }
  if (measuring) {
    update()
    return
  }
  void safeAsync(async () => {
    await loadBody()
    if (cell.isConnected && update()) ctx.state.runningWorkTimes.set(cell, update)
  })()
}

function renderTitleCell(row: HTMLElement, flat: TableTreeRow, project: Project, ctx: TableContext): void {
  const { task } = flat
  new TitleCell(row, {
    task,
    treeGuides: ctx.showSubtreeConnections ? flat.guides : null,
    isLastChild: flat.isLastChild,
    showTagColors: ctx.plugin.settings.showTagColors,
    onOpenNote: task.filePath ? () => { void ctx.plugin.openAsMarkdown(task.filePath!) } : undefined,
    onTitleClick: () => {
      if (['panel', 'native-split', 'floating'].includes(ctx.plugin.settings.taskEditorSurface)) {
        ctx.state.selectedTaskId = task.id
        updateSelectedRow(ctx.state)
      }
      openTaskModal(ctx.plugin, project, {
        task,
        anchor: row,
        onSave: async () => {
          await ctx.onRefresh()
        }
      })
    },
    onTitleSave: async (title) => {
      await ctx.plugin.store.updateTask(project, task.id, { title })
      await ctx.onRefresh()
    },
    onAddSubtask: () => {
      openTaskModal(ctx.plugin, project, {
        parentId: task.id,
        onSave: async () => {
          await ctx.onRefresh()
        }
      })
    }
  })
}

const EMPTY: CustomFieldValue = { kind: 'text', text: '' }

const WIKILINK = /^\[\[.+\]\]$/

/** A person is shown as the avatars assignees get; any other value naming a note, as that note. */
function customFieldValue(app: App, cf: CustomFieldDef, val: unknown, sourcePath: string): CustomFieldValue {
  const values = (Array.isArray(val) ? val : [val]).map(stringifyCustomValue).filter(Boolean)
  if (cf.type === 'person') return { kind: 'people', people: linkedRefs(app, values, sourcePath) }
  if (cf.type === 'checkbox') return { kind: 'checkbox', checked: Boolean(val) }
  if (cf.type === 'url') return { kind: 'url', url: values.join(', ') }
  if (cf.type === 'date') return { kind: 'text', text: values.map((v) => formatDateLong(v) || v).join(', ') }
  if (values.some((v) => WIKILINK.test(v.trim()))) {
    return { kind: 'links', links: linkedRefs(app, values, sourcePath) }
  }
  return { kind: 'text', text: val !== undefined ? stringifyCustomValue(val) : '' }
}

export function updateSelectAllCheckbox(state: TableState): void {
  if (!state.tableBody) return
  const wrapper = state.tableBody.closest('.pm-table-wrapper')
  if (!wrapper) return
  const selectAllCb = wrapper.querySelector<HTMLInputElement>('.pm-select-all-checkbox')
  if (!selectAllCb) return
  const ids = getVisibleTaskIds(state)
  if (ids.length === 0) {
    selectAllCb.checked = false
    selectAllCb.indeterminate = false
  } else if (ids.every((id) => state.selectedTaskIds.has(id))) {
    selectAllCb.checked = true
    selectAllCb.indeterminate = false
  } else if (ids.some((id) => state.selectedTaskIds.has(id))) {
    selectAllCb.checked = false
    selectAllCb.indeterminate = true
  } else {
    selectAllCb.checked = false
    selectAllCb.indeterminate = false
  }
}

export function updateSelectedRow(state: TableState): void {
  if (!state.tableBody) return
  state.tableBody.querySelectorAll('.pm-table-row--selected').forEach((r) => r.removeClass('pm-table-row--selected'))
  if (!state.selectedTaskId) return

  let row = state.tableBody.querySelector(`tr[data-task-id="${state.selectedTaskId}"]`)
  if (!row && state.wrapper && state.renderWindow) {
    // Row is outside the virtual window: scroll it into range and re-render.
    const idx = state.displayRowIndices.get(state.selectedTaskId)
    if (idx === undefined) return
    const thead = state.wrapper.querySelector('thead')
    const headerHeight = thead instanceof HTMLElement ? thead.offsetHeight : 0
    state.wrapper.scrollTop = Math.max(0, idx * state.rowHeight + headerHeight - state.wrapper.clientHeight / 2)
    state.renderWindow()
    row = state.tableBody.querySelector(`tr[data-task-id="${state.selectedTaskId}"]`)
  }
  if (row) {
    row.addClass('pm-table-row--selected')
    ;(row as HTMLElement).scrollIntoView({ block: 'nearest' })
  }
}
