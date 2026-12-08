import { setIcon } from 'obsidian'
import { t } from '@dotpm/core'

export type AgendaCardDetails = { primaryLabel: string; phaseLabel: string; planLabel: string; postponeLabel: string }

export function createAgendaStackControls(doc: Document, count: number, expanded: boolean) {
  const bar = doc.createElement('div')
  bar.className = 'pm-agenda-stack-controls'
  const toggle = bar.createEl('button', {
    cls: 'pm-agenda-stack-toggle',
    text: t(expanded ? 'agenda.collapseReminders' : 'agenda.expandReminders', { count }),
    attr: { type: 'button', 'aria-expanded': String(expanded) }
  })
  setIcon(toggle.createSpan(), expanded ? 'chevron-up' : 'chevrons-up-down')
  const confirmAll = bar.createEl('button', {
    cls: 'pm-agenda-stack-confirm-all',
    text: t('agenda.confirmAllReminders'),
    attr: { type: 'button' }
  })
  return { bar, toggle, confirmAll }
}

export function createAgendaNoticeCard(
  doc: Document,
  options: { message: string; snoozeLabel?: string; preview?: boolean; details?: AgendaCardDetails }
) {
  const { message, snoozeLabel, preview, details } = options
  const card = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div')
  card.className = 'pm-agenda-notice'
  if (preview) card.dataset.preview = 'true'
  const header = card.createDiv('pm-agenda-notice-header')
  const category = header.createSpan('pm-agenda-notice-category')
  setIcon(category.createSpan(), 'bell')
  category.createSpan({ text: t(preview ? 'agenda.previewTitle' : 'agenda.title') })
  if (details) {
    card.dataset.scheduleActions = ''
    header.createSpan({ cls: 'pm-agenda-notice-phase', text: details.phaseLabel })
  }
  const row = card.createDiv('pm-agenda-notice-row')
  const content = row.createDiv({ cls: 'pm-agenda-notice-content', attr: { role: 'status' } })
  const footer = card.createDiv('pm-agenda-notice-footer')
  const open = preview
    ? undefined
    : content.createEl('button', {
        cls: 'pm-agenda-notice-action',
        text: message,
        attr: { type: 'button', title: t('agenda.openReminder') }
      })
  if (preview) content.createSpan({ cls: 'pm-agenda-notice-action', text: message })
  if (details) content.createDiv({ cls: 'pm-agenda-notice-plan', text: details.planLabel })
  const snooze = preview
    ? undefined
    : footer.createEl('button', { cls: 'pm-agenda-notice-snooze', text: snoozeLabel, attr: { type: 'button' } })
  if (!snooze && snoozeLabel) footer.createSpan({ cls: 'pm-agenda-notice-snooze', text: snoozeLabel })
  const confirm = (details ? row : footer).createEl('button', {
    cls: 'pm-agenda-notice-confirm',
    text: details?.primaryLabel ?? t('agenda.confirmReminder'),
    attr: { type: 'button' }
  })
  let postpone: HTMLButtonElement | undefined
  let cancel: HTMLButtonElement | undefined
  let cancelPrompt: HTMLButtonElement | undefined
  let back: HTMLButtonElement | undefined
  if (details && snooze) {
    snooze.empty()
    setIcon(snooze.createSpan(), 'bell-ring')
    snooze.createSpan({ text: t('agenda.snoozeShort') })
    snooze.setAttribute('title', snoozeLabel ?? '')
    postpone = footer.createEl('button', {
      cls: 'pm-agenda-notice-postpone', attr: { type: 'button', title: details.postponeLabel }
    })
    setIcon(postpone.createSpan(), 'calendar-clock')
    postpone.createSpan({ text: t('agenda.postponeShort') })
    cancelPrompt = footer.createEl('button', {
      cls: 'pm-agenda-notice-cancel-prompt', attr: { type: 'button', 'aria-label': t('agenda.cancelItem') }
    })
    setIcon(cancelPrompt.createSpan(), 'circle-x')
    cancelPrompt.createSpan({ text: t('common.cancel') })
    const confirmation = card.createDiv('pm-agenda-notice-cancel-actions')
    confirmation.hidden = true
    back = confirmation.createEl('button', {
      cls: 'pm-agenda-notice-back', text: t('agenda.keepReminder'), attr: { type: 'button' }
    })
    cancel = confirmation.createEl('button', {
      cls: 'pm-agenda-notice-cancel', text: t('agenda.confirmCancelItem'), attr: { type: 'button' }
    })
  }
  return { card, header, open, snooze, confirm, postpone, cancel, cancelPrompt, back }
}
