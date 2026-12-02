import type { WorkHistoryStatus } from '@dotpm/core'
import { setIcon } from 'obsidian'
import { workHistoryKinds } from '../views/gantt/workHistory'

export function renderTimeStatusIcon(badge: HTMLElement, status: WorkHistoryStatus): void {
  setIcon(badge, workHistoryKinds[status].icon)
  if (status !== 'start') return

  const svg = badge.querySelector('svg')
  if (!svg) return
  // Use strokes for the two bars in pixel mode. Keep the original filled icon for legacy styles.
  const bars = svg.ownerDocument.createElementNS(svg.namespaceURI, 'path')
  bars.setAttribute('d', 'M5.5 5v14m13-14v14')
  bars.setAttribute('fill', 'none')
  svg.append(bars)
}
