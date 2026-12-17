import { columnWidth, type ViewFields } from '@dotpm/core'

const leading = [26, 26, 26]
const actions = 32
const reserved = leading.reduce((sum, width) => sum + width, actions)
const minimums: Record<string, number> = {
  status: 74,
  priority: 54,
  start: 72,
  due: 72,
  completed: 72,
  progress: 64,
  time: 54
}

function minimum(id: string, viewport: number): number {
  return id === 'title' ? Math.max(112, Math.min(148, Math.floor(viewport * 0.4))) : (minimums[id] ?? 48)
}

/** Keep saved widths as preferences. Only the available space above the minima can shrink. */
export function fitTaskColumns(ids: string[], fields: ViewFields, viewport: number): number[] {
  const floors = ids.map((id) => minimum(id, viewport))
  const preferred = ids.map((id, i) => Math.max(floors[i], columnWidth(fields, id) ?? 320))
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
  const target = Math.max(viewport - reserved, sum(floors))
  const delta = target - sum(preferred)
  if (!delta) return preferred
  const weights = preferred.map((width, i) => (delta < 0 ? width - floors[i] : width))
  const total = sum(weights)
  let cumulative = 0
  let allocated = 0
  return preferred.map((width, i) => {
    cumulative += weights[i]
    const next = Math.round((delta * cumulative) / total)
    const result = width + next - allocated
    allocated = next
    return result
  })
}

/** Always start from the pointer-down layout, including when reversing direction. */
export function resizeTaskColumn(
  ids: string[],
  base: number[],
  viewport: number,
  index: number,
  width: number
): number[] {
  const next = [...base]
  // The outer divider has no data column to its right. Move the edge itself;
  // the trailing actions cell takes up any space left before the viewport edge.
  if (index === ids.length - 1) {
    next[index] = Math.max(minimum(ids[index], viewport), width)
    return next
  }
  if (ids[index] === 'title' && ids.length > 1) {
    width = Math.min(width, Math.max(base[index], Math.floor(viewport * 0.65)))
  }
  let delta = Math.max(minimum(ids[index], viewport), width) - base[index]
  // Undo any manual overflow before giving space back to neighbours.
  if (delta < 0) {
    const excess = base.reduce((sum, size) => sum + size, reserved) - viewport
    const release = Math.min(-delta, Math.max(0, excess))
    next[index] -= release
    delta += release
  }
  for (let i = index + 1; delta && i < ids.length; i++) {
    const take = Math.min(delta, next[i] - minimum(ids[i], viewport))
    next[i] -= take
    next[index] += take
    delta -= take
  }
  // Once neighbours reach their minimum, a deliberate wider drag can scroll.
  if (delta > 0) next[index] += delta
  return next
}

export function taskColumns(table: HTMLTableElement, wrapper: HTMLElement, ids: string[], fields: ViewFields) {
  const group = table.createEl('colgroup')
  for (const width of leading) group.createEl('col').style.width = width + 'px'
  const columns = ids.map(() => group.createEl('col'))
  const tail = group.createEl('col')
  let viewport = wrapper.clientWidth
  let base = fitTaskColumns(ids, fields, viewport)
  let current = base
  const paint = (sizes: number[]) => {
    current = sizes
    table.style.setProperty('--pm-title-indent-max', Math.floor((sizes[ids.indexOf('title')] ?? 148) * 0.3) + 'px')
    columns.forEach((col, i) => {
      col.style.width = sizes[i] + 'px'
    })
    const total = sizes.reduce((sum, width) => sum + width, reserved)
    tail.style.width = actions + Math.max(0, viewport - total) + 'px'
    table.style.width = Math.max(viewport, total) + 'px'
  }
  paint(base)
  return {
    reflow() {
      const width = wrapper.clientWidth
      if (!width || width === viewport) return
      viewport = width
      base = fitTaskColumns(ids, fields, viewport)
      paint(base)
    },
    preview(id: string, width?: number) {
      paint(width === undefined ? base : resizeTaskColumn(ids, base, viewport, ids.indexOf(id), width))
    },
    commit() {
      base = current
      return Object.fromEntries(ids.map((id, i) => [id, base[i]]))
    }
  }
}
