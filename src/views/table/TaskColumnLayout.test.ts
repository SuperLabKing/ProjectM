import { describe, expect, it } from 'vitest'
import { fitTaskColumns, resizeTaskColumn } from './TaskColumnLayout'

describe('task grid layout', () => {
  const ids = ['title', 'status', 'priority', 'due', 'completed', 'progress']
  const fields = { table: { visible: ids, widths: { title: 420, status: 115 } } }
  const total = (widths: number[]) => widths.reduce((sum, value) => sum + value, 110)

  it('fills the viewport with saved widths, restoring them after a split', () => {
    const wide = fitTaskColumns(ids, fields, 2360)
    expect(total(wide)).toBe(2360)
    const split = fitTaskColumns(ids, fields, 768)
    expect(total(split)).toBe(768)
    expect(split.every((size, index) => size < wide[index])).toBe(true)
    expect(fitTaskColumns(ids, fields, 2360)).toEqual(wide)
    expect(fields.table.widths).toEqual({ title: 420, status: 115 })
  })

  it('keeps the preceding dividers fixed, including when dragging the last one', () => {
    const base = fitTaskColumns(ids, fields, 1800)
    ids.forEach((_, i) => {
      for (const delta of [-27, 42]) {
        const next = resizeTaskColumn(ids, base, 1800, i, base[i] + delta)
        expect(next.slice(0, i)).toEqual(base.slice(0, i))
        expect(next[i]).toBe(base[i] + delta)
        expect(total(next)).toBe(i === ids.length - 1 ? 1800 + delta : 1800)
      }
    })
  })

  it('reserves room beside a pinned title and allows manual overflow at minimum widths', () => {
    const narrow = fitTaskColumns(ids, fields, 300)
    expect(total(narrow)).toBeGreaterThan(300)
    expect(narrow[0]).toBeLessThan(150)
    const next = resizeTaskColumn(ids, narrow, 300, 0, 1000)
    expect(next[0]).toBe(195)
    expect(resizeTaskColumn(ids, next, 300, 0, narrow[0])).toEqual(narrow)
  })
})
