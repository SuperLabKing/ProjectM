// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { DEFAULT_TIME_STATUS_COLORS } from '@dotpm/core'
import { normalizeTimeStatusColors, resolveTimeStatusColors, writeTimeStatusPalette } from './timeStatusPalette'

describe('time status palette', () => {
  it('preserves valid appearance options and clears the published styles', () => {
    const palette = normalizeTimeStatusColors({
      completion: { background: '#123', textBold: false, textSize: 130, symbolBold: true, symbolSize: 125, border: '#abc', borderWidth: 2 },
      plan: { textSize: 151, symbolSize: '120', borderWidth: -1, symbolWidth: 2.01 },
      start: { textBold: true, symbolWidth: 7 },
      hold: { textWeight: 825, textBold: false, symbolWidth: 3.5, symbolBold: false },
      cancellation: { textWeight: 901, symbolWidth: 7.1, symbolBold: false }
    })
    expect(palette.plan).toBeUndefined()
    const doc = document.implementation.createHTMLDocument()
    const style = doc.documentElement.style
    writeTimeStatusPalette(doc, palette)
    expect(style.getPropertyValue('--pm-time-completion-font-weight')).toBe('400')
    expect(style.getPropertyValue('--pm-time-start-font-weight')).toBe('900')
    expect(style.getPropertyValue('--pm-time-start-text-stroke')).toBe('0.32px')
    expect(style.getPropertyValue('--pm-time-hold-font-weight')).toBe('825')
    expect(style.getPropertyValue('--pm-time-hold-text-stroke')).toBe('0.2px')
    expect(style.getPropertyValue('--pm-time-cancellation-font-weight')).toBe('')
    expect(palette.completion).not.toHaveProperty('textBold')
    expect(style.getPropertyValue('--pm-time-completion-symbol-stroke')).toBe('5')
    expect(style.getPropertyValue('--pm-time-start-symbol-stroke')).toBe('7')
    expect(style.getPropertyValue('--pm-time-start-symbol-ring')).toBe('2.2px')
    expect(style.getPropertyValue('--pm-time-cancellation-symbol-stroke')).toBe('1.5')
    expect(style.getPropertyValue('--pm-time-hold-symbol-stroke')).toBe('3.5')
    expect(style.getPropertyValue('--pm-time-hold-symbol-ring')).toBe('0.8px')
    expect(decodeURIComponent(style.getPropertyValue('--pm-time-hold-glyph'))).toContain('stroke-width="0.91"')
    expect(style.getPropertyValue('--pm-time-completion-text-scale')).toBe('1.3')
    expect(style.getPropertyValue('--pm-time-completion-symbol-scale')).toBe('1.25')
    expect(decodeURIComponent(style.getPropertyValue('--pm-time-completion-glyph'))).toContain('scale(1.25)')
    expect(style.getPropertyValue('--pm-time-completion-border-color')).toBe('#aabbcc')
    expect(style.getPropertyValue('--pm-time-completion-border-width')).toBe('2px')
    writeTimeStatusPalette(doc)
    expect(style.getPropertyValue('--pm-time-completion-text-scale')).toBe('')
    expect(style.getPropertyValue('--pm-time-completion-border-width')).toBe('')
  })

  it('preserves legacy review colors and prioritizes valid values from the shared palette', () => {
    const colors = normalizeTimeStatusColors(
      { start: '#abc', hold: { background: 'invalid', symbol: '#123456', text: '#fee' } },
      { start: '#112233', hold: '#998877', cancellation: '#778899' }
    )
    expect(colors).toEqual({
      start: { background: '#aabbcc' },
      hold: { background: '#998877', symbol: '#123456', text: '#ffeeee' },
      cancellation: { background: '#778899' }
    })
    expect(resolveTimeStatusColors(colors, 'plan').background).toBe(DEFAULT_TIME_STATUS_COLORS.plan)
  })

  it('publishes matching states and legible glyphs for both dark and light fills', () => {
    const doc = document.implementation.createHTMLDocument()
    const { style } = doc.documentElement
    writeTimeStatusPalette(doc, {
      start: { background: '#000000', textStrokeWidth: 0.35, symbolStrokeWidth: 1.2, textWeight: 700 },
      completion: { background: '#ffffff', symbol: '#345678', text: '#102030', capsuleBackground: '#abc', pickerBackground: '#234' }
    })
    expect(style.getPropertyValue('--pm-time-start-ink')).toBe('#ffffff')
    expect(style.getPropertyValue('--pm-time-start-capsule-bg')).toBe('')
    expect(style.getPropertyValue('--pm-time-start-text-stroke')).toBe('0.35px')
    expect(style.getPropertyValue('--pm-time-start-symbol-stroke')).toBe('1.2px')
    expect(style.getPropertyValue('--pm-time-start-symbol-ring')).toBe('1.2px')
    expect(style.getPropertyValue('--pm-time-start-symbol-vector-effect')).toBe('non-scaling-stroke')
    expect(decodeURIComponent(style.getPropertyValue('--pm-time-start-glyph'))).toContain('stroke-width="1.2" vector-effect="non-scaling-stroke"')
    expect(style.getPropertyValue('--pm-time-completion-capsule-bg')).toBe('#abc')
    expect(style.getPropertyValue('--pm-time-completion-picker-bg')).toBe('#234')
    expect(style.getPropertyValue('--pm-time-completion-ink')).toBe('#345678')
    expect(style.getPropertyValue('--pm-time-completion-solid-text')).toBe('#102030')
    expect(style.getPropertyValue('--pm-time-completion-text')).toBe('#102030')
    expect(style.getPropertyValue('--pm-time-completion-glyph')).toContain('%23345678')
    expect(style.getPropertyValue('--pm-time-start-text')).toBe('')
    expect(style.getPropertyValue('--pm-time-start-solid-text')).toBe('#ffffff')
    expect(style.getPropertyValue('--pm-time-start-glyph')).toContain('%23ffffff')
    expect(style.getPropertyValue('--pm-time-plan')).toBe(DEFAULT_TIME_STATUS_COLORS.plan)
    writeTimeStatusPalette(doc)
    expect(style.getPropertyValue('--pm-time-start-glyph')).toBe('')
    expect(style.getPropertyValue('--pm-time-plan')).toBe('')
    expect(style.getPropertyValue('--pm-time-completion-text')).toBe('')
  })
})
