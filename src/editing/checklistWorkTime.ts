import { t } from '@dotpm/core'

export const WORK_TIME_REFRESH_MS = 15_000

export function formatChecklistWorkTime(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  return hours
    ? t('time.checklistHoursMinutes', { hours, minutes: minutes % 60 })
    : t('time.checklistMinutes', { minutes })
}
