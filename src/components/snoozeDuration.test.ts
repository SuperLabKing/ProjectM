import { expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@dotpm/core'
import { delayOptions } from './snoozeDuration'

it('keeps the previous snooze duration without changing the two schedule defaults', () => {
  const settings = { ...DEFAULT_SETTINGS, snoozeMinutes: 42 }
  expect(delayOptions(settings, 'snooze')).toEqual({ minutes: 42, choices: [5, 10, 15, 30, 60, 42] })
  expect(delayOptions(settings, 'postpone').minutes).toBe(30)
  expect(delayOptions(settings, 'extend').minutes).toBe(15)
})

it('keeps custom order and rejects invalid or duplicate shortcuts', () => {
  const settings = { ...DEFAULT_SETTINGS, extendMinutes: 1440, reminderChoices: { extend: [30, 0, 1440, 30, 1441, 5] } }
  expect(delayOptions(settings, 'extend')).toEqual({ minutes: 1440, choices: [30, 1440, 5] })
  expect(delayOptions(settings, 'postpone').choices).toEqual([15, 30, 60, 1440])
})
