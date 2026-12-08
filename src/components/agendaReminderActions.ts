import { MarkdownView } from 'obsidian'
import type PMPlugin from '#main'
import { Temporal, findTaskById, t, type Task } from '@dotpm/core'
import { changeReminderChecklistState } from '../editing/enhancements.cjs'
import { agendaDate, replaceChecklistPlan, type AgendaDate, type AgendaItem } from '../views/agendaEntries'
import type { ReminderSlot } from './timedReminderSchedule'

export type ReminderAction = 'start' | 'done' | 'cancel' | 'postpone'
type Target = AgendaItem & { reminderId: string }

function dateText(date?: AgendaDate): string {
  return date ? date.day + (date.time ? ' ' + date.time : '') : ''
}

export function shiftedReminderPlan(item: AgendaItem, phase: ReminderSlot['phase'], minutes: number) {
  const shift = (date?: AgendaDate): AgendaDate | undefined => {
    if (!date?.time) return date
    const next = Temporal.PlainDateTime.from(date.day + 'T' + date.time).add({ minutes })
    return { day: next.toPlainDate().toString(), time: next.toPlainTime().toString({ smallestUnit: 'minute' }) }
  }
  const endOnly = phase === 'end' && item.statusTone === 'active'
  return { start: endOnly ? item.start : shift(item.start), due: shift(item.due) }
}

export async function applyReminderAction(
  plugin: PMPlugin, item: Target, phase: ReminderSlot['phase'], action: ReminderAction, minutes: number, now = Date.now()
): Promise<void> {
  const { vault, workspace } = plugin.app
  const stale = () => new Error(t('agenda.reminderChanged'))
  const samePlan = (start?: AgendaDate, due?: AgendaDate) =>
    dateText(start) === dateText(item.start) && dateText(due) === dateText(item.due)

  if (item.line === undefined) {
    const ref = plugin.index.task(item.reminderId.slice(5))
    const project = ref?.projectPath ? await plugin.store.loadProjectByPath(ref.projectPath) : null
    const task = project && ref ? findTaskById(project, ref.id) : null
    const projectRef = ref?.projectPath ? plugin.index.projectRef(ref.projectPath) : null
    if (!project || !task || !projectRef || task.archived || task.status === 'cancelled' ||
        plugin.index.completeStatuses(projectRef).has(task.status) || !samePlan(agendaDate(task.start), agendaDate(task.due)) ||
        (task.status === 'in-progress') !== (item.statusTone === 'active')) throw stale()
    const patch: Partial<Task> = {}
    if (action === 'postpone') {
      const plan = shiftedReminderPlan(item, phase, minutes)
      if (dateText(plan.start) !== dateText(item.start)) patch.start = dateText(plan.start)
      if (dateText(plan.due) !== dateText(item.due)) patch.due = dateText(plan.due)
    } else if (action === 'start') {
      patch.status = 'in-progress'
      patch.actualStartedAt = task.actualStartedAt || new Date(now).toISOString()
    } else {
      patch.status = action === 'cancel' ? 'cancelled' : 'done'
      patch.actualFinishedAt = new Date(now).toISOString()
    }
    if (!Object.keys(patch).length) throw stale()
    await plugin.store.updateTask(project, task.id, patch)
    return
  }

  const file = vault.getFileByPath(item.path)
  if (!file) throw stale()
  const target = await plugin.agendaSource.checklistTarget(file, item.reminderId)
  if (!target || target.terminal || target.statusTone !== item.statusTone || !samePlan(target.start, target.due))
    throw stale()
  const edit = (source: string) => {
    const lines = source.split(/\r?\n/)
    if (lines[target.line] !== target.text) throw stale()
    if (action !== 'postpone') {
      return changeReminderChecklistState(source, target.line, action, now, vault)
    }
    const plan = shiftedReminderPlan(target, phase, minutes)
    lines[target.line] = replaceChecklistPlan(target.text, plan.start, plan.due)
    return lines.join(source.includes('\r\n') ? '\r\n' : '\n')
  }
  const view = workspace.getLeavesOfType('markdown').map(leaf => leaf.view).find(
    (view): view is MarkdownView => view instanceof MarkdownView && view.file === file && view.getMode() === 'source'
  )
  if (view) {
    const current = view.editor.getValue()
    const updated = edit(current)
    const previous = current.split(/\r?\n/)
    const changes = updated.split(/\r?\n/).flatMap((text, line) =>
      text === previous[line] ? [] : [{ from: { line, ch: 0 }, to: { line, ch: previous[line].length }, text }]
    )
    view.editor.transaction({ changes })
    await view.save()
  } else {
    await vault.process(file, edit)
  }
}
