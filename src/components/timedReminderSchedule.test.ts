import { describe, expect, it } from 'vitest'
import { intervalReminderKey, reminderSlots, shouldSendReminder } from './timedReminderSchedule'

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
})
