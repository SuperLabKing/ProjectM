import {
  DEFAULT_TIME_STATUS_COLORS,
  readColor,
  type PMSettings,
  type TimeStatus,
  type TimeStatusAppearance,
  type TimeStatusColorPart,
  type WorkHistoryStatus
} from '@dotpm/core'

type Palette = PMSettings['timeStatusColors']
export const timeStatuses = Object.keys(DEFAULT_TIME_STATUS_COLORS) as TimeStatus[]
export const timeStatusColorParts: readonly TimeStatusColorPart[] = ['background', 'text', 'symbol', 'border']
export const timeStatusSizeRange = { min: 75, max: 150 }
export const timeStatusBorderRange = { min: 0, max: 4 }

export function normalizeTimeStatusColors(current: Partial<Record<TimeStatus, unknown>> | undefined, legacy?: Partial<Record<TimeStatus, unknown>>): Palette {
  const colors: Palette = {}
  for (const status of timeStatuses) {
    const saved = current?.[status]
    const parts: TimeStatusAppearance = {}
    const options = saved && typeof saved === 'object' ? saved as Record<string, unknown> : {}
    for (const part of timeStatusColorParts) {
      const color = readColor(options[part]) ?? (part === 'background' ? readColor(saved) ?? readColor(legacy?.[status]) : null)
      if (color) parts[part] = color
    }
    for (const key of ['textSize', 'symbolSize', 'borderWidth'] as const) {
      const value = options[key]
      const { min, max } = key === 'borderWidth' ? timeStatusBorderRange : timeStatusSizeRange
      if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) parts[key] = value
    }
    for (const key of ['textBold', 'symbolBold'] as const) {
      const value = options[key]
      if (typeof value === 'boolean') parts[key] = value
    }
    if (Object.keys(parts).length) colors[status] = parts
  }
  return colors
}

export function resolveTimeStatusColors(palette: Palette, status: TimeStatus) {
  const parts = palette[status]
  const background = parts?.background ?? DEFAULT_TIME_STATUS_COLORS[status]
  const contrast = contrastInk(background)
  return {
    background,
    border: parts?.border ?? background,
    symbol: parts?.symbol ?? contrast,
    text: parts?.text,
    solidText: parts?.text ?? contrast
  }
}

function contrastInk(color: string): string {
  const [red, green, blue] = [1, 3, 5].map((index) => {
    const channel = parseInt(color.slice(index, index + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.179 ? '#000000' : '#ffffff'
}

const paths: Record<WorkHistoryStatus, string> = {
  start: 'M5 4v8m6-8v8',
  completion: 'm4 8 3 3 5-6',
  hold: 'M6 3l7 5-7 5z',
  cancellation: 'm5 5 6 6m0-6-6 6'
}

function checkboxGlyph(status: WorkHistoryStatus, ink: string, bold?: boolean, scale = 1): string {
  const stroke = `stroke="${ink}" stroke-linecap="round" stroke-linejoin="round"`
  const style = status === 'hold'
    ? `fill="${ink}" ${bold ? `${stroke} stroke-width="1.6"` : ''}`
    : `fill="none" ${stroke} stroke-width="${bold === undefined ? 2 : bold ? 3.6 : 1.5}"`
  const transform = scale === 1 ? '' : ` transform="translate(8 8) scale(${scale}) translate(-8 -8)"`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="${paths[status]}" ${style}${transform}/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

export function writeTimeStatusPalette(doc: Document, palette?: Palette): void {
  for (const status of timeStatuses) {
    writeTimeStatusColor(doc.documentElement.style, palette, status)
  }
}

export function writeTimeStatusColor(style: CSSStyleDeclaration, palette: Palette | undefined, status: TimeStatus): void {
  const key = '--pm-time-' + status
  if (!palette) {
    for (const suffix of ['', '-ink', '-solid-text', '-text', '-dot', '-glyph', '-text-scale', '-font-weight', '-text-stroke',
      '-symbol-scale', '-symbol-stroke', '-symbol-ring', '-border-color', '-border-width']) style.removeProperty(key + suffix)
    return
  }
  const { background, symbol, text, solidText } = resolveTimeStatusColors(palette, status)
  style.setProperty(key, background)
  style.setProperty(key + '-ink', symbol)
  style.setProperty(key + '-solid-text', solidText)
  style.setProperty(key + '-text', text ?? '')
  style.setProperty(key + '-dot', palette[status]?.symbol ?? background)
  const parts = palette[status]
  style.setProperty(key + '-text-scale', String((parts?.textSize ?? 100) / 100))
  style.setProperty(key + '-font-weight', parts?.textBold === undefined ? '' : parts.textBold ? '900' : '400')
  // Keep the explicit bold option visible even when the font only provides one bold face.
  style.setProperty(key + '-text-stroke', parts?.textBold ? '.32px' : '0px')
  style.setProperty(key + '-symbol-scale', String((parts?.symbolSize ?? 100) / 100))
  style.setProperty(key + '-symbol-stroke', parts?.symbolBold === undefined ? '' : parts.symbolBold ? '5' : '1.5')
  style.setProperty(key + '-symbol-ring', parts?.symbolBold ? '1.4px' : '0px')
  style.setProperty(key + '-border-color', parts?.border ?? background)
  style.setProperty(key + '-border-width', `${parts?.borderWidth ?? (parts?.border ? 1 : 0)}px`)
  if (status !== 'plan') style.setProperty(key + '-glyph', checkboxGlyph(status, symbol, parts?.symbolBold, (parts?.symbolSize ?? 100) / 100))
}
