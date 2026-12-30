import { Temporal } from '@dotpm/core'
import { reminderTime, type AgendaDate, type AgendaItem } from '../views/agendaEntries'

const MINUTE_MS = 60_000
export const MAX_INTERVAL_REMINDER_LEAD = 120

export interface ReminderSlot {
  phase: 'point' | 'start' | 'end'
  at: number
  time: string
}

function timedSlot(date: AgendaDate & { time: string }, zone: string, phase: ReminderSlot['phase']): ReminderSlot {
  const at = Temporal.PlainDateTime.from(`${date.day}T${date.time}`).toZonedDateTime(zone).epochMilliseconds
  return { phase, at, time: date.time }
}

export function reminderSlots(start: AgendaDate | undefined, due: AgendaDate | undefined, zone: string): ReminderSlot[] {
  if (start?.time && due?.time) {
    const first = timedSlot({ day: start.day, time: start.time }, zone, 'start')
    const last = timedSlot({ day: due.day, time: due.time }, zone, 'end')
    if (first.at < last.at) return [first, last]
  }
  const point = reminderTime(start, due)
  return point?.time ? [timedSlot({ day: point.day, time: point.time }, zone, 'point')] : []
}

export function intervalReminderKey(id: string, slot: ReminderSlot): string {
  return `interval:${slot.phase}:${slot.at}:${id}`
}

export function shouldSendReminder(
  slot: ReminderSlot, now: number, startLead: number, endLead: number, catchUpMinutes: number | null = null
): boolean {
  const lead = slot.phase === 'start' ? startLead : slot.phase === 'end' ? endLead : 0
  const minutes = Number.isFinite(lead) ? Math.min(MAX_INTERVAL_REMINDER_LEAD, Math.max(0, Math.round(lead))) : 10
  const elapsed = now - (slot.at - minutes * MINUTE_MS)
  return elapsed >= 0 && (catchUpMinutes === null || elapsed < catchUpMinutes * MINUTE_MS)
}

export function isReminderEligible(slot: ReminderSlot, tone: AgendaItem['statusTone']): boolean {
  if (tone === 'held') return false
  if (slot.phase === 'point') return true
  return slot.phase === (tone === 'active' ? 'end' : 'start')
}

export function shiftedReminderPlan(item: AgendaItem, phase: ReminderSlot['phase'], minutes: number, now = Date.now(), zone = Temporal.Now.timeZoneId()) {
  const endOnly = phase === 'end'
  const anchor = endOnly ? item.due : reminderTime(item.start, item.due)
  // A late response moves the whole range from the click minute, preserving its duration.
  if (anchor?.time) {
    const current = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone).toPlainDateTime()
    const planned = Temporal.PlainDateTime.from(anchor.day + 'T' + anchor.time)
    minutes += Math.max(0, Math.floor(planned.until(current, { largestUnit: 'minute' }).minutes))
  }
  const shift = (date?: AgendaDate): AgendaDate | undefined => {
    if (!date?.time) return date
    const next = Temporal.PlainDateTime.from(date.day + 'T' + date.time).add({ minutes })
    return { day: next.toPlainDate().toString(), time: next.toPlainTime().toString({ smallestUnit: 'minute' }) }
  }
  return { start: endOnly ? item.start : shift(item.start), due: shift(item.due) }
}
