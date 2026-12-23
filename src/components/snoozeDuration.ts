import { tn, type PMSettings } from '@dotpm/core'

export const MAX_SNOOZE_MINUTES = 1440

export function isSnoozeDuration(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= MAX_SNOOZE_MINUTES
}

export function snoozeDuration(value: number): number {
  return isSnoozeDuration(value) ? value : 10
}

export function snoozeDurationLabel(minutes: number): string {
  return minutes % 60 === 0 ? tn('agenda.hours', minutes / 60) : tn('agenda.minutes', minutes)
}

export const delayDefaults = {
  snooze: { minutes: 10, choices: [5, 10, 15, 30, 60] },
  postpone: { minutes: 30, choices: [15, 30, 60, 1440] },
  extend: { minutes: 15, choices: [5, 10, 15, 30] }
}
export type DelayKind = keyof typeof delayDefaults

export function delayOptions(settings: PMSettings, kind: DelayKind) {
  const fallback = delayDefaults[kind]
  const value = settings[`${kind}Minutes`] ?? fallback.minutes
  const minutes = isSnoozeDuration(value) ? value : fallback.minutes
  const saved = settings.reminderChoices?.[kind]
  const valid = Array.isArray(saved) ? saved.filter(isSnoozeDuration) : []
  return { minutes, choices: [...new Set([...(valid.length ? valid : fallback.choices), minutes])] }
}
