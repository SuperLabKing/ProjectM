import type { WorkHistoryStatus } from '@dotpm/core'
import { setIcon } from 'obsidian'
import { workHistoryKinds } from '../views/gantt/workHistory'

export function renderTimeStatusIcon(badge: HTMLElement, status: WorkHistoryStatus): void {
  setIcon(badge, workHistoryKinds[status].icon)
  const svg = badge.querySelector('svg')
  if (!svg) return
  if (status === 'completion' || status === 'cancellation') {
    // Draw the mark in the badge's coordinate space to avoid separate subpixel rounding.
    svg.classList.add('pm-wh-centered-mark')
    if (status === 'completion') svg.querySelector('path')?.setAttribute('d', 'M4 12.2 9 17.2 20 6.2')
    const mark = svg.ownerDocument.createElementNS(svg.namespaceURI, 'g')
    mark.append(...Array.from(svg.children))
    svg.append(mark)
    return
  }
  if (status !== 'start') return

  // Use strokes for the two bars in pixel mode. Keep the original filled icon for legacy styles.
  const bars = svg.ownerDocument.createElementNS(svg.namespaceURI, 'path')
  bars.setAttribute('d', 'M5.5 5v14m13-14v14')
  bars.setAttribute('fill', 'none')
  svg.append(bars)
}
