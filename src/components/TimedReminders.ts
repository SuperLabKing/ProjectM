import type PMPlugin from '#main'
import { Temporal, t } from '@dotpm/core'
import { safeAsync } from '@dotpm/ui'
import { parsePickerInput, normalizePickerInput } from '../editing/enhancements.cjs'
import { AgendaNotices } from '#ui/agendaNavigation'
import type { WindowSource } from '#ui/agendaWindowCapture'
import type { AgendaItem } from '../views/agendaEntries'
import { delayOptions, snoozeDurationLabel } from './snoozeDuration'
import { intervalReminderKey, isReminderEligible, shiftedReminderPlan, reminderSlots, shouldSendReminder, type ReminderSlot } from './timedReminderSchedule'
import { applyReminderAction, type ReminderAction } from './agendaReminderActions'

const STORAGE_KEY = 'dotpm-timed-reminders-shown'
const SNOOZE_KEY = 'dotpm-reminders-snoozed'
const SNOOZE_COUNT_KEY = 'dotpm-reminders-snooze-counts'
const CHECK_MS = 5000
const EXACT_KEY = 'projectmaster-reminders-exact'

type ReminderTarget = Pick<AgendaItem, 'path' | 'line'> & { reminderId: string }

type TimedItem = ReminderSlot & { key: string; item: AgendaItem & ReminderTarget }

export class TimedReminders {
  private interval: number | null = null
  private revision = 0
  private loadedRevision = -1
  private loading = false
  private scheduled: TimedItem[] = []
  private activeItems = new Map<string, AgendaItem>()
  private shown: Set<string>
  private exact = new Map<string, string>()
  // Honor outstanding snoozes created before the action was removed.
  private snoozed: Map<string, number>
  private snoozeCounts = new Map<string, number>()
  private snoozeListeners = new Set<() => void>()
  private notices: AgendaNotices
  private changing = new Set<string>()

  constructor(private plugin: PMPlugin) {
    const { app } = plugin
    this.notices = new AgendaNotices(plugin)
    const stored: unknown = app.loadLocalStorage(STORAGE_KEY)
    this.shown = new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [])
    const exact: unknown = app.loadLocalStorage(EXACT_KEY)
    if (exact && typeof exact === 'object') {
      for (const [id, key] of Object.entries(exact)) if (typeof key === 'string') this.exact.set(id, key)
    }
    const pending: unknown = app.loadLocalStorage(SNOOZE_KEY)
    this.snoozed = new Map()
    if (pending && typeof pending === 'object') {
      for (const [id, until] of Object.entries(pending)) {
        if (typeof until === 'number' && Number.isFinite(until)) this.snoozed.set(id, until)
      }
    }
    const counts: unknown = app.loadLocalStorage(SNOOZE_COUNT_KEY)
    if (counts && typeof counts === 'object') {
      for (const [id, count] of Object.entries(counts)) {
        if (typeof count === 'number' && Number.isSafeInteger(count) && count > 0) this.snoozeCounts.set(id, count)
      }
    }
  }

  start(): void {
    const { app } = this.plugin
    if (this.interval !== null) return
    const invalidate = () => this.revision++
    this.plugin.register(this.plugin.index.onChange(invalidate))
    this.plugin.registerEvent(app.metadataCache.on('resolved', invalidate))
    this.plugin.registerEvent(app.vault.on('modify', invalidate))
    this.plugin.registerEvent(app.vault.on('delete', invalidate))
    this.plugin.registerEvent(app.vault.on('rename', invalidate))
    const check = safeAsync(() => this.check())
    this.interval = window.setInterval(check, CHECK_MS)
    this.plugin.registerInterval(this.interval)
    this.plugin.registerDomEvent(window, 'focus', check)
    this.plugin.registerDomEvent(document, 'visibilitychange', () => {
      if (!document.hidden) check()
    })
  }

  stop(): void {
    if (this.interval !== null) window.clearInterval(this.interval)
    this.interval = null
    this.revision++
    this.notices.clear()
  }

  snoozeCount(id: string | undefined): number {
    return id ? (this.snoozeCounts.get(id) ?? 0) : 0
  }

  setWindowSource(source?: WindowSource): void {
    this.notices.setWindowSource(source)
  }

  get windowSource(): WindowSource | undefined {
    return this.notices.windowSource
  }

  refreshNoticeStyle(): void {
    this.notices.syncStyle()
  }

  private previewDetails(ending: boolean) {
    const day = Temporal.Now.plainDateISO().toString()
    return this.scheduleActions({
      key: 'preview', at: 0, phase: ending ? 'end' : 'start', time: ending ? '11:30' : '09:30',
      item: {
        reminderId: 'preview', path: '', title: '', source: '', status: '', statusTone: ending ? 'active' : 'todo',
        start: { day, time: '09:30' }, due: { day, time: '11:30' }
      }
    }).details
  }

  previewNotice(doc: Document, ending = false): void {
    this.notices.preview(doc, this.previewDetails(ending))
  }

  previewDesktopNotice(): void {
    this.notices.previewDesktop(this.previewDetails(false))
  }

  onSnoozeChanged(listener: () => void): () => void {
    this.snoozeListeners.add(listener)
    return () => this.snoozeListeners.delete(listener)
  }

  notifyOnce(key: string, item: ReminderTarget, message: string, snoozeKey = item.reminderId, slot?: TimedItem): void {
    if (this.shown.has(key) || this.snoozed.has(snoozeKey)) return
    this.shown.add(key)
    this.plugin.app.saveLocalStorage(STORAGE_KEY, [...this.shown])
    this.show(item, message, slot)
  }

  private show(item: ReminderTarget, message: string, slot?: TimedItem): void {
    this.notices.show(item, message, slot && this.scheduleActions(slot))
  }

  private scheduleActions(slot: TimedItem) {
    const { phase, item, time } = slot
    const ending = phase === 'end' || (phase === 'point' && item.statusTone === 'active')
    const format = (start?: AgendaItem['start'], due?: AgendaItem['due']) => {
      if (start?.time && due?.time)
        return start.day === due.day ? start.time + '–' + due.time : start.day + ' ' + start.time + ' – ' + due.day + ' ' + due.time
      return start?.time ?? due?.time ?? time
    }
    const extend = phase === 'end' && item.statusTone === 'active'
    const { minutes, choices } = delayOptions(this.plugin.settings, extend ? 'extend' : 'postpone')
    const clock = () => slot.key === 'preview' ? new Date(item.start!.day + 'T09:20').getTime() : Date.now()
    const result = (duration: number, now = clock()) => {
      const plan = shiftedReminderPlan(item, phase, duration, now)
      const day = (plan.start ?? plan.due)?.day
      const prefix = day && day !== (item.start ?? item.due)?.day && (!plan.due || !plan.start || plan.start.day === plan.due.day) ? day + ' ' : ''
      return prefix + format(plan.start, plan.due)
    }
    const customShift = (value: string) => {
      const input = normalizePickerInput(value).replace(/^\+\s*/, '')
      const now = clock()
      const anchor = new Date(now)
      anchor.setSeconds(0, 0)
      const target = phase === 'end' ? item.due : item.start?.time ? item.start : item.due
      if (!target?.time || !input) return
      const base = new Date(Math.max(anchor.getTime(), new Date(target.day + 'T' + target.time).getTime()))
      const duration = parsePickerInput('现在 ' + input, anchor, base)
      let minutes: number
      if ('duration' in duration && duration.duration) {
        minutes = duration.duration
      } else {
        const point = parsePickerInput(input, anchor, base)
        if ('error' in point || !point.withTime || point.end || point.deadline) return
        const wall = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes())
        minutes = (wall(point.start) - wall(base)) / 60000
      }
      if (!Number.isSafeInteger(minutes) || minutes <= 0) return
      return { minutes, now, result: result(minutes, now) }
    }
    const label = t('agenda.postponeShort') + ' ' + snoozeDurationLabel(minutes)
    return {
      key: this.displayKey(slot),
      details: {
        primaryLabel: t(ending ? 'agenda.completeReminder' : 'columns.start'),
        phaseLabel: phase === 'point' || this.exact.get(item.reminderId) === slot.key ? time : t(phase === 'start' ? 'agenda.beforeStart' : 'agenda.beforeEnd', { time }),
        planLabel: t('agenda.reminderPlan', { time: format(item.start, item.due) }),
        shiftLabel: label, customShift,
        shiftChoices: choices.map(n => ({ minutes: n, label: snoozeDurationLabel(n), get result() { return result(n) } })),
        postponeLabel: label
      },
      confirm: () => this.change(slot, ending ? 'done' : 'start', minutes),
      postpone: (chosen = minutes, now = Date.now()) => this.change(slot, 'postpone', chosen, now),
      cancel: () => this.change(slot, 'cancel', minutes)
    }
  }

  private async change(slot: TimedItem, action: ReminderAction, minutes: number, now = Date.now()): Promise<void> {
    const id = slot.item.reminderId
    if (this.changing.has(id)) throw new Error(t('agenda.reminderActionFailed'))
    this.changing.add(id)
    this.revision++
    try {
      await applyReminderAction(this.plugin, slot.item, slot.phase, action, minutes, now)
      this.exact.delete(id)
      if (action === 'postpone') {
        const plan = shiftedReminderPlan(slot.item, slot.phase, minutes, now)
        const next = reminderSlots(plan.start, plan.due, Temporal.Now.timeZoneId()).find(s => s.phase === slot.phase)
        if (next && next.phase !== 'point') this.exact.set(id, intervalReminderKey(id, next))
        if (slot.phase === 'point') {
          this.shown.delete(slot.key)
          this.plugin.app.saveLocalStorage(STORAGE_KEY, [...this.shown])
        }
        this.snoozeCounts.set(id, this.snoozeCount(id) + 1)
        this.plugin.app.saveLocalStorage(SNOOZE_COUNT_KEY, Object.fromEntries(this.snoozeCounts))
      }
      this.plugin.app.saveLocalStorage(EXACT_KEY, Object.fromEntries(this.exact))
      if (action === 'postpone') for (const listener of this.snoozeListeners) listener()
      let removed = false
      for (const current of this.scheduled) {
        if (current.item.reminderId === id && (action !== 'start' || current.phase === 'start'))
          removed = this.snoozed.delete(current.key) || removed
      }
      if (removed) this.saveSnoozed()
    } finally {
      this.revision++
      this.changing.delete(id)
    }
  }

  private saveSnoozed(): void {
    this.plugin.app.saveLocalStorage(SNOOZE_KEY, Object.fromEntries(this.snoozed))
  }

  private displayKey(slot: TimedItem): string {
    return JSON.stringify([slot.key, slot.at, slot.item.start, slot.item.due, slot.item.statusTone])
  }

  private timedTitle({ item }: TimedItem): string {
    return t('agenda.reminderTitle', { task: item.title, source: item.source })
  }

  async check(checkAt?: number): Promise<void> {
    if (this.interval === null || !this.plugin.index.ready || this.loading) return
    if (!this.plugin.settings.notificationsEnabled && !this.snoozed.size) return
    const revision = this.revision
    if (revision !== this.loadedRevision) {
      this.loading = true
      try {
        const terminal = new Set<string>()
        const items = await this.plugin.agendaSource.load(
          () => this.revision === revision,
          (id) => terminal.add(id)
        )
        if (this.revision !== revision) return
        const zone = Temporal.Now.timeZoneId()
        this.activeItems.clear()
        this.scheduled = items.flatMap((item) => {
          const id = item.reminderId
          if (!id) return []
          this.activeItems.set(id, item)
          return reminderSlots(item.start, item.due, zone).filter(
            slot => isReminderEligible(slot, item.statusTone)
          ).map((slot) => ({
            ...slot,
            key: slot.phase === 'point' ? id : intervalReminderKey(id, slot),
            item: { ...item, reminderId: id }
          }))
        })
        const scheduledKeys = new Set(this.scheduled.map(({ key }) => key))
        let reset = false
        for (const [id, key] of this.exact) {
          if (!this.changing.has(id) && !scheduledKeys.has(key) && (terminal.has(id) || this.activeItems.has(id))) {
            this.exact.delete(id)
            reset = true
          }
        }
        if (reset) this.plugin.app.saveLocalStorage(EXACT_KEY, Object.fromEntries(this.exact))
        this.notices.dismissStale(new Set(this.scheduled.map(slot => this.displayKey(slot))))
        let removed = false
        for (const id of terminal) {
          if (!this.activeItems.has(id) && this.snoozed.delete(id)) removed = true
        }
        for (const key of this.snoozed.keys()) {
          if (key.startsWith('interval:') && !scheduledKeys.has(key)) {
            this.snoozed.delete(key)
            removed = true
          }
        }
        if (removed) this.saveSnoozed()
        this.loadedRevision = revision
      } finally {
        this.loading = false
      }
    }
    if (!this.plugin.settings.notificationsEnabled) return
    const now = checkAt ?? Date.now()
    for (const [id, until] of this.snoozed) {
      if (now < until) continue
      this.snoozed.delete(id)
      this.saveSnoozed()
      const timed = this.scheduled.find(slot => slot.key === id)
      if (timed) {
        this.show(timed.item, this.timedTitle(timed), timed)
        continue
      }
      const item = this.activeItems.get(id)
      if (item)
        this.show({ ...item, reminderId: id }, t('agenda.snoozedReminder', { task: item.title, source: item.source }))
    }
    const { notificationStartLeadMinutes, notificationEndLeadMinutes, notificationCatchUpMinutes } = this.plugin.settings
    for (const slot of this.scheduled) {
      if (this.changing.has(slot.item.reminderId)) continue
      const exact = this.exact.get(slot.item.reminderId) === slot.key
      if (!shouldSendReminder(slot, now, exact ? 0 : notificationStartLeadMinutes,
        exact ? 0 : notificationEndLeadMinutes, notificationCatchUpMinutes)) continue
      this.notifyOnce(slot.key, slot.item, this.timedTitle(slot), slot.key, slot)
    }
  }
}
