import { describe, expect, it } from 'vitest'
import { isReminderEligible, shiftedReminderPlan, intervalReminderKey, reminderSlots, shouldSendReminder } from './timedReminderSchedule'

const zone = 'Asia/Shanghai'
const day = '2026-12-08'
const ms = (time: string) => Date.parse(time)

describe('timed agenda reminders', () => {
  it('uses independent leads and keys for the beginning and end of a timed range', () => {
    const [start, end] = reminderSlots({ day, time: '09:00' }, { day, time: '12:30' }, zone)
    expect(shouldSendReminder(start, ms('2026-12-08T08:49:59+08:00'), 10, 10)).toBe(false)
    expect(shouldSendReminder(start, ms('2026-12-08T08:50:00+08:00'), 10, 10)).toBe(true)
    expect(shouldSendReminder(start, ms('2026-12-08T09:16:00+08:00'), 10, 10)).toBe(true)
    expect(shouldSendReminder(start, ms('2026-12-08T09:20:00+08:00'), 10, 10, 30)).toBe(false)
    expect(shouldSendReminder(end, ms('2026-12-08T12:20:00+08:00'), 10, 10)).toBe(true)
    expect(shouldSendReminder(end, ms('2026-12-08T12:20:00+08:00'), 10, 5)).toBe(false)
    expect(shouldSendReminder(end, ms('2026-12-08T12:25:00+08:00'), 10, 5)).toBe(true)
    expect(intervalReminderKey('task:a', start)).not.toBe(intervalReminderKey('task:a', end))
  })

  it('defaults to unlimited catch-up and honors a custom window from the original reminder time', () => {
    const [point] = reminderSlots(undefined, { day, time: '09:00' }, zone)
    expect(point.phase).toBe('point')
    expect(shouldSendReminder(point, ms('2026-12-08T08:59:59+08:00'), 30, 30)).toBe(false)
    expect(shouldSendReminder(point, ms('2026-12-08T09:16:00+08:00'), 30, 30)).toBe(true)
    expect(shouldSendReminder(point, ms('2027-01-08T09:16:00+08:00'), 30, 30)).toBe(true)
    expect(shouldSendReminder(point, ms('2026-12-08T09:16:00+08:00'), 30, 30, 15)).toBe(false)
    expect(shouldSendReminder(point, ms('2026-12-08T09:29:59+08:00'), 30, 30, 30)).toBe(true)
    expect(shouldSendReminder(point, ms('2026-12-08T09:30:00+08:00'), 30, 30, 30)).toBe(false)
  })

  it('handles overnight ranges and keeps date-only entries out of the timed schedule', () => {
    const [start, end] = reminderSlots({ day, time: '23:55' }, { day: '2026-12-09', time: '00:05' }, zone)
    expect(start.at).toBe(ms('2026-12-08T23:55:00+08:00'))
    expect(end.at).toBe(ms('2026-12-09T00:05:00+08:00'))
    expect(shouldSendReminder(end, ms('2026-12-08T23:55:00+08:00'), 10, 10)).toBe(true)
    expect(reminderSlots({ day }, { day: '2026-12-09' }, zone)).toEqual([])
  })

  const range = {
    path: '', title: '', source: '', status: '',
    start: { day, time: '10:00' }, due: { day, time: '12:00' }
  }
  it('schedules only the relevant phase, even after the planned end', () => {
    const slots = reminderSlots(range.start, range.due, zone)
    expect(slots.filter(s => isReminderEligible(s, 'todo'))).toEqual([slots[0]])
    expect(slots.filter(s => isReminderEligible(s, 'active'))).toEqual([slots[1]])
    expect(slots.filter(s => isReminderEligible(s, 'held'))).toEqual([])
  })

  it('preserves duration across repeated and overdue postponements', () => {
    const first = shiftedReminderPlan(range, 'start', 5, ms(day + 'T09:50+08:00'), zone)
    expect(first.start?.time).toBe('10:05')
    expect(first.due?.time).toBe('12:05')
    const second = shiftedReminderPlan({ ...range, ...first }, 'start', 5, ms(day + 'T10:08:45+08:00'), zone)
    expect(second.start?.time).toBe('10:13')
    expect(second.due?.time).toBe('12:13')
  })

  it('extends from the later of the scheduled end and current minute, including overnight', () => {
    expect(shiftedReminderPlan(range, 'end', 5, ms(day + 'T11:50+08:00'), zone).due?.time).toBe('12:05')
    const next = shiftedReminderPlan(range, 'end', 15, ms(day + 'T23:55+08:00'), zone)
    expect(next.start).toEqual(range.start)
    expect(next.due).toEqual({ day: '2026-12-09', time: '00:10' })
    const end = reminderSlots(next.start, next.due, zone)[1]
    expect(shouldSendReminder(end, end.at - 1, 0, 0)).toBe(false)
    expect(shouldSendReminder(end, end.at, 0, 0)).toBe(true)
  })
})
