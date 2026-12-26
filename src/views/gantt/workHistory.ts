import type { ExperimentSection } from '../../experimentSections'
import type { WorkHistoryStatus } from '@dotpm/core'
import type { AgendaDate } from '../agendaEntries'
import type { TimelineChecklistEntry } from './timelineDates'

export const workHistoryKinds = {
  start: { label: 'status.inProgress', icon: 'pause' },
  completion: { label: 'projectTimeline.completed', icon: 'check' },
  hold: { label: 'projectTimeline.held', icon: 'play' },
  cancellation: { label: 'projectTimeline.cancelled', icon: 'x' }
} as const satisfies Record<WorkHistoryStatus, { label: string; icon: string }>

export type HistoryLevel = 'project' | 'subproject' | 'task' | 'subtask' | 'experiment' | 'parent-checklist'

export interface HistorySource {
  title: string
  level: HistoryLevel
}

export interface ChecklistTarget {
  path: string
  taskId: string
  line: number
  text: string
}

export interface HistoryEvent {
  day: string
  time?: string
  firstStart?: AgendaDate
  kind: WorkHistoryStatus
  taskId?: string
  projectPath?: string
  target?: ChecklistTarget
  details?: { markdown: string; sourcePath: string; sourceLines?: readonly number[] }
  title: string
  experiment?: ExperimentSection
  checklistText: string
  source: readonly HistorySource[]
}

export function checklistHistoryEvents(
  checklist: readonly TimelineChecklistEntry[],
  source: readonly HistorySource[],
  note?: Pick<ChecklistTarget, 'path' | 'taskId'>,
  sourcePath = note?.path ?? '',
  sections: ExperimentSection[] = []
): HistoryEvent[] {
  const records: HistoryEvent[] = []
  for (const check of checklist) {
    if (check.hasChildren && check.automatic) continue
    const { start, end, ongoing, event } = check.actual
    const date = ongoing ? start : end
    const kind = ongoing ? 'start' : event
    if (!date || !kind) continue
    const target = note ? { ...note, line: check.line, text: check.text } : undefined
    const details = check.details ? { markdown: check.details, sourcePath, sourceLines: target && check.detailLines } : undefined
    const experiment = sections.find(s => check.line > s.line && check.line < s.end)
    const path: HistorySource[] = [...source]
    if (experiment) path.push({ title: experiment.title, level: 'experiment' })
    if (check.parentTitle) path.push({ title: check.parentTitle, level: 'parent-checklist' })
    records.push({ ...date, experiment, kind, firstStart: ongoing ? undefined : start, title: check.title, checklistText: check.text, source: path, target, details })
  }
  return records
}

export type HistorySortOrder = 'asc' | 'desc'

export function historyDays(events: readonly HistoryEvent[], first: string, last: string, order: HistorySortOrder = 'desc') {
  const days = new Map<string, HistoryEvent[]>()
  const direction = order === 'asc' ? 1 : -1
  const ordered = events
    .filter((event) => event.day >= first && event.day < last)
    .sort((a, b) => {
      const day = a.day.localeCompare(b.day)
      if (day) return day * direction
      if (!a.time || !b.time) return Number(!a.time) - Number(!b.time)
      return a.time.localeCompare(b.time) * direction
    })
  for (const entry of ordered) {
    const list = days.get(entry.day) ?? []
    list.push(entry)
    days.set(entry.day, list)
  }
  return days
}
