import { Temporal } from '@dotpm/core'
import { agendaDate, readChecklistSchedule, type AgendaDate } from '../agendaEntries'

export interface TimelineDates {
  start?: AgendaDate
  end?: AgendaDate
  ongoing?: boolean
  event?: 'completion' | 'cancellation' | 'hold'
}

const checklist = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[([ /xXcC~-])\]\s*(.*)$/
const linePrefix = /^((?:[ \t]*>[ \t]?)*)([ \t]*)((?:[-*+]|\d+[.)])[ \t]+)?/
const timestamp = '(\\d{4}-\\d{2}-\\d{2}(?:[ T]\\d{2}:\\d{2})?)'
const stateDate = new RegExp('(开始|进行|完成|搁置|取消)\\s*@\\s*' + timestamp, 'g')
const recordedStart = new RegExp('data-pm-start="' + timestamp + '"|始于\\s*@\\s*' + timestamp, 'g')
const taskClock = /%%dotpm-clock:\d+,\d+,(\d+)(?:,auto-(start|done|cancel|hold)(,manual)?)?%%/
const automaticMarks: Record<string, TimelineChecklistEntry['mark']> = {
  start: 'active', done: 'done', cancel: 'cancelled', hold: 'held'
}
const stateMarks = {
  开始: 'active',
  进行: 'active',
  完成: 'done',
  搁置: 'held',
  取消: 'cancelled'
} as const

export function timelineDay(value: AgendaDate): number {
  const [hours, minutes] = (value.time ?? '0:0').split(':').map(Number)
  return Date.parse(value.day + 'T00:00:00Z') / 86_400_000 + (hours * 60 + minutes) / 1440
}

export function datesOf(start: string, end: string): TimelineDates {
  return { start: agendaDate(start), end: agendaDate(end) }
}

export interface TimelineChecklistEntry {
  line: number
  title: string
  mark: 'todo' | 'active' | 'held' | 'done' | 'cancelled'
  plan: TimelineDates
  actual: TimelineDates
  details?: string
  detailLines?: number[]
  parentTitle?: string
  hasChildren?: boolean
  automatic?: boolean
}

const columns = (text: string) => [...text].reduce((width, char) => char === '\t' ? width + 4 - width % 4 : width + 1, 0)

function readChecklistDetails(lines: string[], line: number): { details: string; detailLines: number[] } | undefined {
  const [, quotes, whitespace, prefix] = linePrefix.exec(lines[line]) ?? []
  if (!prefix) return undefined
  const quoteDepth = quotes.replace(/[^>]/g, '').length
  const required = columns(whitespace + prefix)
  const details: string[] = []
  const detailLines: number[] = []
  let childIndent: number | undefined
  let fence: string | undefined
  for (let index = line + 1; index < lines.length; index++) {
    let text = lines[index]
    for (let depth = 0; depth < quoteDepth; depth++) {
      const marker = /^[ \t]*>[ \t]?/.exec(text)
      if (!marker) return meaningfulDetails(details, detailLines)
      text = text.slice(marker[0].length)
    }
    if (!text.trim()) {
      if (childIndent === undefined) {
        details.push('')
        detailLines.push(index)
      }
      continue
    }
    const spaces = /^[ \t]*/.exec(text)![0]
    const indent = columns(spaces)
    if (indent < required) break
    if (childIndent !== undefined && indent > childIndent) continue
    childIndent = undefined
    const content = ' '.repeat(indent - required) + text.slice(spaces.length)
    if (!fence && checklist.test(content)) {
      // Child checkboxes have their own review records.
      childIndent = indent
      continue
    }
    const boundary = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content)
    if (boundary) {
      if (!fence) fence = boundary[1]
      else if (fence[0] === boundary[1][0] && boundary[1].length >= fence.length && !boundary[2].trim()) fence = undefined
    }
    details.push(content)
    detailLines.push(index)
  }
  return meaningfulDetails(details, detailLines)
}

function meaningfulDetails(lines: string[], sourceLines: number[]): { details: string; detailLines: number[] } | undefined {
  const first = lines.findIndex(Boolean)
  const last = lines.findLastIndex(Boolean)
  if (first < 0) return undefined
  const details = lines.slice(first, last + 1).join('\n')
  if (!details.replace(/%%[\s\S]*?%%|<!--[\s\S]*?-->/g, '').trim()) return undefined
  return { details, detailLines: sourceLines.slice(first, last + 1) }
}

/** Read the same scheduled syntax as Agenda and the recorded editing timestamps. */
export function timelineChecklist(description: string): TimelineChecklistEntry[] {
  const entries: TimelineChecklistEntry[] = []
  const lines = description.split(/\r?\n/)
  const parents: { title: string; quoteDepth: number; contentIndent: number; entry?: TimelineChecklistEntry }[] = []
  let fence: string | undefined
  for (const [line, source] of lines.entries()) {
    const delimiter = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/.exec(source)
    if (delimiter && !fence) {
      fence = delimiter[1]
      continue
    }
    if (fence) {
      if (delimiter && delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) {
        fence = undefined
      }
      continue
    }
    if (!source.trim()) continue
    const [, quotes, whitespace, prefix] = linePrefix.exec(source)!
    const quoteDepth = quotes.replace(/[^>]/g, '').length
    const indent = columns(whitespace)
    while (parents.length) {
      const parent = parents.at(-1)!
      if (parent.quoteDepth < quoteDepth) {
        const outerIndent = columns(quotes.match(/^[ \t]*/)?.[0] ?? '')
        if (parent.quoteDepth || outerIndent >= parent.contentIndent) break
      }
      if (parent.quoteDepth === quoteDepth && indent >= parent.contentIndent) break
      parents.pop()
    }
    const task = checklist.exec(source)
    if (!task) continue
    const schedule = readChecklistSchedule(source, true)
    const body = task[2].replace(/%%[^\r\n]*?%%/g, (comment) =>
      comment.includes('pm-time') || comment.includes('data-pm-start') ? comment : ''
    )
    const plain = body.replace(/<[^>]*>/g, '')
    const history = [...plain.matchAll(stateDate)].flatMap(([, label, value]) => {
      const date = agendaDate(value)
      return date ? [{ label: label as keyof typeof stateMarks, date }] : []
    })
    const marker = task[1].toLowerCase()
    const state = history[history.length - 1]?.label as keyof typeof stateMarks | undefined
    const mark =
      (state && stateMarks[state]) ??
      schedule?.mark ??
      (marker === 'x'
        ? 'done'
        : marker === 'c' || marker === '~'
          ? 'cancelled'
          : marker === '/'
            ? 'active'
            : marker === '-'
              ? 'held'
              : 'todo')
    const savedClock = taskClock.exec(source)
    const start = [
      clockDate(savedClock?.[1]),
      ...history.filter(({ label }) => label === '开始' || label === '进行').map(({ date }) => date),
      ...[...body.matchAll(recordedStart)].flatMap((match) => {
        const date = agendaDate(match[1] ?? match[2])
        return date ? [date] : []
      })
    ]
      .filter((date): date is AgendaDate => !!date)
      .sort((a, b) => timelineDay(a) - timelineDay(b))[0]
    const event = [...history]
      .reverse()
      .find(
        ({ label }) =>
          (mark === 'done' && label === '完成') ||
          (mark === 'cancelled' && label === '取消') ||
          (mark === 'held' && label === '搁置')
      )
    const actual: TimelineDates = {
      start: mark === 'todo' ? undefined : start,
      end: event?.date,
      ongoing: mark === 'active' && !!start,
      event: event ? (mark === 'done' ? 'completion' : mark === 'cancelled' ? 'cancellation' : 'hold') : undefined
    }
    const stateAt = plain.search(stateDate)
    const title = schedule?.title ?? (stateAt < 0 ? plain : plain.slice(0, stateAt)).replace(/[\s*_~]+$/, '').trim()
    if (!title) continue
    const enclosing = parents.at(-1)
    const parent = enclosing?.quoteDepth === quoteDepth ? enclosing : undefined
    if (parent?.entry) parent.entry.hasChildren = true
    let entry: TimelineChecklistEntry | undefined
    if (schedule || actual.start || actual.end) {
      const details = actual.end || actual.ongoing ? readChecklistDetails(lines, line) : undefined
      entry = { line, title, mark, plan: { start: schedule?.start, end: schedule?.due }, actual, ...details }
      if (parent) entry.parentTitle = parent.title
      if (savedClock?.[2] && !savedClock[3] && automaticMarks[savedClock[2]] === mark) entry.automatic = true
      entries.push(entry)
    }
    if (prefix) parents.push({ title, quoteDepth, contentIndent: columns(whitespace + prefix), entry })
  }
  return entries
}

/** Read dated checklists at their zero-based positions in the original Markdown file. */
export function timelineNoteChecklist(markdown: string): (TimelineChecklistEntry & { text: string })[] {
  const frontmatter = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(markdown)?.[0] ?? ''
  const offset = frontmatter.split(/\r?\n/).length - 1
  const body = markdown.slice(frontmatter.length).replace(/(?:^|\r?\n)## Subtasks[ \t]*(?:\r?\n|$)[\s\S]*$/, '')
  const lines = body.split(/\r?\n/)
  return timelineChecklist(body).map((entry) => ({
    ...entry,
    detailLines: entry.detailLines?.map((line) => line + offset),
    line: entry.line + offset,
    text: lines[entry.line]
  }))
}

function clockDate(timestamp: string | undefined): AgendaDate | undefined {
  const epoch = Number(timestamp)
  if (!Number.isSafeInteger(epoch) || epoch <= 0 || epoch > 253_402_300_799_999) return undefined
  return agendaDate(
    Temporal.Instant.fromEpochMilliseconds(epoch)
      .toZonedDateTimeISO(Temporal.Now.timeZoneId())
      .toPlainDateTime()
      .toString({ smallestUnit: 'minute' })
  )
}

export function chartBounds(points: number[], current: number): [number, number] {
  if (!points.length) return [current - 3, current + 9]
  let start = Infinity
  let end = -Infinity
  for (const point of points) {
    start = Math.min(start, point)
    end = Math.max(end, point)
  }
  start = Math.floor(start) - 1
  const tickSpacing = Math.max(2, Math.ceil((Math.ceil(end) + 1 - start) / 6))
  return [start, start + 6 * tickSpacing]
}

export function axisDate(day: number): string {
  return new Date(Math.floor(day) * 86_400_000).toISOString().slice(0, 10)
}

export type FixedTimelineSpan = 'around7' | 'around14' | 'month' | 'quarter' | 'year'

const isBefore = (a: Temporal.PlainDate, b: Temporal.PlainDate) => Temporal.PlainDate.compare(a, b) < 0

/** Calendar windows are half-open so an event at midnight belongs to only one view. */
export function timelineWindow(span: FixedTimelineSpan, anchor: Temporal.PlainDate, offset = 0, current = anchor) {
  let first: Temporal.PlainDate
  let focus: Temporal.PlainDate
  let duration: Temporal.DurationLike
  let step: Temporal.DurationLike
  if (span === 'around7' || span === 'around14') {
    const radius = span === 'around7' ? 7 : 14
    const days = radius * 2 + 1
    focus = anchor.add({ days: days * offset })
    first = focus.subtract({ days: radius })
    duration = { days }
    step = { days: 1 }
  } else if (span === 'month') {
    first = anchor.with({ day: 1 }).add({ months: offset })
    focus = first
    duration = { months: 1 }
    step = { days: 7 }
  } else if (span === 'quarter') {
    first = anchor.with({ day: 1, month: Math.floor((anchor.month - 1) / 3) * 3 + 1 }).add({ months: offset * 3 })
    focus = first
    duration = { months: 3 }
    step = { months: 1 }
  } else {
    first = anchor.with({ month: 1, day: 1 }).add({ years: offset })
    focus = first
    duration = { years: 1 }
    step = { months: 1 }
  }
  let last = first.add(duration)
  if (!isBefore(current, first) && isBefore(current, last)) {
    if (span === 'month') {
      const before = current.subtract({ days: 7 })
      const after = current.add({ days: 8 })
      if (isBefore(before, first)) first = before
      if (isBefore(last, after)) last = after
    } else if (span === 'year') {
      if (current.month === 1) first = first.subtract({ months: 1 })
      if (current.month === 12) last = last.add({ months: 1 })
    }
  }
  const dayNumber = (date: Temporal.PlainDate) => timelineDay({ day: date.toString() })
  const ticks: number[] = []
  for (let date = first; Temporal.PlainDate.compare(date, last) < 0; date = date.add(step)) {
    ticks.push(dayNumber(date))
  }
  return { start: dayNumber(first), end: dayNumber(last), ticks, focus }
}
