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
export const timeStatusColorParts: readonly TimeStatusColorPart[] = ['background', 'capsuleBackground', 'pickerBackground', 'text', 'symbol', 'border']
export const timeStatusSizeRange = { min: 75, max: 150 }
export const timeStatusBorderRange = { min: 0, max: 4, step: 1 }
const timeStatusWeightRange = { min: 100, max: 900 }
const timeStatusSymbolWidthRange = { min: 1.5, max: 7 }
export const timeStatusTextStrokeRange = { min: 0, max: 1, step: 0.05 }
export const timeStatusSymbolStrokeRange = { min: 0.2, max: 2.5, step: 0.05 }
const legacyBoldSymbolWidth = 5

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
    for (const [key, { min, max }] of [
      ['textSize', timeStatusSizeRange],
      ['symbolSize', timeStatusSizeRange],
      ['borderWidth', timeStatusBorderRange],
      ['textWeight', timeStatusWeightRange]
    ] as const) {
      const value = options[key]
      if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) parts[key] = value
    }
    for (const [key, { min, max, step }] of [
      ['textStrokeWidth', timeStatusTextStrokeRange],
      ['symbolStrokeWidth', timeStatusSymbolStrokeRange]
    ] as const) {
      const value = options[key]
      if (typeof value === 'number' && value >= min && value <= max && Math.abs(value - Math.round(value / step) * step) < 1e-8) {
        parts[key] = value
      }
    }
    if (parts.textWeight === undefined && typeof options.textBold === 'boolean') {
      parts.textWeight = options.textBold ? 900 : 400
    }
    const width = options.symbolWidth
    const { min, max } = timeStatusSymbolWidthRange
    if (typeof width === 'number' && width >= min && width <= max && width === Number(width.toFixed(1))) {
      parts.symbolWidth = width
    } else if (typeof options.symbolBold === 'boolean') {
      parts.symbolWidth = options.symbolBold ? legacyBoldSymbolWidth : min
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
    capsuleBackground: parts?.capsuleBackground,
    pickerBackground: parts?.pickerBackground,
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

export function legacyTextStroke(weight: number | undefined): number {
  return Math.round(Math.max(0, (weight ?? 700) - 700) * 0.16) / 100
}

export function legacySymbolStroke(status: TimeStatus, width: number | undefined, size = 100): number {
  if (status === 'plan') return Number((1.4 * (legacySymbolThickness(width) ?? 0)).toFixed(2))
  const viewBoxWidth = (status === 'start' || status === 'hold' ? 6 : 7) * size / 100
  return (width ?? (status === 'start' ? 1.5 : 3.1)) * viewBoxWidth / 24
}

function legacySymbolThickness(width: number | undefined): number | undefined {
  const { min } = timeStatusSymbolWidthRange
  return width === undefined ? undefined : (width - min) / (legacyBoldSymbolWidth - min)
}

const paths: Record<WorkHistoryStatus, string> = {
  start: 'M5 4v8m6-8v8',
  completion: 'm4 8 3 3 5-6',
  hold: 'M6 3l7 5-7 5z',
  cancellation: 'm5 5 6 6m0-6-6 6'
}

function checkboxGlyph(status: WorkHistoryStatus, ink: string, thickness: number | undefined, scale: number, pixels: number | undefined): string {
  const stroke = `stroke="${ink}" stroke-linecap="round" stroke-linejoin="round"`
  const width = pixels ?? (status === 'hold'
    ? (1.6 * (thickness ?? 0)).toFixed(2)
    : thickness === undefined ? '2' : (1.5 + 2.1 * thickness).toFixed(2))
  const vectorEffect = pixels === undefined ? '' : ' vector-effect="non-scaling-stroke"'
  const fill = status === 'hold' ? ink : 'none'
  const transform = scale === 1 ? '' : ` transform="translate(8 8) scale(${scale}) translate(-8 -8)"`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="${paths[status]}" fill="${fill}" ${stroke} stroke-width="${width}"${vectorEffect}${transform}/></svg>`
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
    for (const suffix of ['', '-capsule-bg', '-picker-bg', '-ink', '-solid-text', '-text', '-dot', '-glyph', '-text-scale', '-font-weight', '-text-stroke',
      '-symbol-scale', '-symbol-stroke', '-symbol-vector-effect', '-symbol-pixel-mode', '-symbol-ring', '-border-color', '-border-width']) style.removeProperty(key + suffix)
    return
  }
  const { background, capsuleBackground, pickerBackground, symbol, text, solidText } = resolveTimeStatusColors(palette, status)
  style.setProperty(key, background)
  style.setProperty(key + '-capsule-bg', capsuleBackground ?? '')
  style.setProperty(key + '-picker-bg', pickerBackground ?? '')
  style.setProperty(key + '-ink', symbol)
  style.setProperty(key + '-solid-text', solidText)
  style.setProperty(key + '-text', text ?? '')
  style.setProperty(key + '-dot', palette[status]?.symbol ?? background)
  const parts = palette[status]
  style.setProperty(key + '-text-scale', String((parts?.textSize ?? 100) / 100))
  const weight = parts?.textWeight
  style.setProperty(key + '-font-weight', weight === undefined ? '' : String(weight))
  const stroke = parts?.textStrokeWidth ?? legacyTextStroke(weight)
  style.setProperty(key + '-text-stroke', `${stroke}px`)
  style.setProperty(key + '-symbol-scale', String((parts?.symbolSize ?? 100) / 100))
  const symbolWidth = parts?.symbolWidth
  const pixels = parts?.symbolStrokeWidth
  const thickness = legacySymbolThickness(symbolWidth)
  style.setProperty(key + '-symbol-stroke', pixels === undefined ? String(symbolWidth ?? '') : `${pixels}px`)
  style.setProperty(key + '-symbol-vector-effect', pixels === undefined ? '' : 'non-scaling-stroke')
  style.setProperty(key + '-symbol-pixel-mode', pixels === undefined ? '' : '1')
  const ring = pixels ?? Number((1.4 * (thickness ?? 0)).toFixed(2))
  style.setProperty(key + '-symbol-ring', `${ring}px`)
  style.setProperty(key + '-border-color', parts?.border ?? background)
  style.setProperty(key + '-border-width', `${parts?.borderWidth ?? (parts?.border ? 1 : 0)}px`)
  if (status !== 'plan') style.setProperty(key + '-glyph', checkboxGlyph(status, symbol, thickness, (parts?.symbolSize ?? 100) / 100, pixels))
}
