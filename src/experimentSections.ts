import type { App, Editor } from 'obsidian'

export function headerEnhancerActive(app: App, path?: string): boolean {
  if (!path) return false
  type Enhancer = { getDocumentAutoNumberingState?: (path: string) => boolean }
  const host = app as App & { plugins?: { plugins?: Record<string, Enhancer> } }
  const plugin = host.plugins?.plugins?.['header-enhancer']
  if (!plugin) return false
  // Avoid competing writes if the other plugin is still loading.
  try { return plugin.getDocumentAutoNumberingState?.(path) ?? true } catch { return true }
}

export function insertExperiment(editor: Editor, name: string, external = false): void {
  const lines = editor.getValue().split('\n')
  const at = experimentBodyEnd(lines)
  const pos = at ? { line: at - 1, ch: lines[at - 1].length } : { line: 0, ch: 0 }
  const count = experimentSections(lines.join('\n')).length
  const separate = at && lines[at - 1].trim() !== '---' && count
  const prefix = separate ? '\n\n---\n\n' : at ? '\n\n' : ''
  const line = pos.line + prefix.split('\n').length - 1
  const body = experimentTemplate(name, count + 1, external)
  editor.replaceRange(prefix + body + '\n\n', pos)
  const ch = body.indexOf('\n') - name.length
  const from = { line, ch }
  const to = { line, ch: ch + name.length }
  editor.setSelection(from, to)
  editor.scrollIntoView({ from, to }, true)
  editor.focus()
}

export interface ExperimentSection {
  id: string
  title: string
  purpose: string
  line: number
  end: number
  markdown: string
  sourceLines: number[]
  ordinal: number
  headings: number[]
}

export function experimentTemplate(name: string, ordinal = 1, external = false): string {
  const lines = ['# ' + ordinal + (external ? ' ' : '. ') + name]
  for (const [i, label] of ['实验目的', '实验方案', '实验材料', '实验过程', '实验结果', '分析讨论'].entries()) {
    lines.push('## ' + ordinal + '.' + (i + 1) + ' ' + label, '- ')
  }
  return lines.join('\n')
}

const boldSection = /^ {0,3}\*\*(?:\d+\.\d+[ \t]+\S.*|实验目的|实验方案|实验材料|实验过程|实验结果|分析讨论)\*\*[ \t]*$/

// ProjectMaster regenerates these links after the task body on save.
export function experimentBodyEnd(lines: string[]): number {
  const children = lines.findIndex(line => /^## Subtasks\s*$/.test(line))
  let end = children < 0 ? lines.length : children
  while (end > 0 && !lines[end - 1].trim()) end--
  if (end > 0 && /^(Project|Parent): \[\[.*\]\]\s*$/.test(lines[end - 1])) end--
  return end
}

export function experimentSections(text: string): ExperimentSection[] {
  if (!text.includes('##')) return []
  const lines = text.split(/\r?\n/)
  const sections: ExperimentSection[] = []
  let current: { title: string; line: number; id: string } | undefined
  let legacyMarkerLine = -1
  let topLevel = false
  const partHeading = /^ {0,3}##[ \t]+(?:\d+\.\d+[ \t]+\S.*|实验目的|实验方案|实验材料|实验过程|实验结果|分析讨论)\s*$/
  let headings: number[] = []
  const marker = /^\s*<!--\s*pm:experiment\s+([\w-]+)\s*-->\s*$/
  const templateLabel = /^ {0,3}\*\*\d+\.\d+[ \t]+(?:实验目的|实验方案|实验材料|实验过程|实验结果|分析讨论)\*\*/
  const occurrences = new Map<string, number>()
  const finish = (end: number, nextExperiment = false) => {
    if (!current) return
    if (nextExperiment) {
      while (end > current.line && !lines[end - 1].trim()) end--
      if (lines[end - 1]?.trim() === '---') end--
    }
    const sourceLines: number[] = []
    for (let n = current.line; n < end; n++) if (n !== legacyMarkerLine) sourceLines.push(n)
    const index = headings.findIndex(n =>
      /^ {0,3}(?:\*\*|#{2,3}[ \t]+)(?:\d+\.\d+[ \t]+)?实验目的(?:\*\*)?\s*$/.test(lines[n])
    )
    const purpose = index < 0 ? '' : lines.slice(headings[index] + 1, headings[index + 1] ?? end)
      .map(line => line.replace(/^\s*[-*+](?:\s+|$)/, ''))
      .join(' ').replace(/\s+/g, ' ').trim()
    sections.push({ ...current, purpose, end, sourceLines, headings, ordinal: sections.length + 1, markdown: sourceLines.map(n => lines[n]).join('\n') })
    headings = []
    current = undefined
  }
  let fence = ''
  let frontmatter = lines[0]?.trim() === '---'
  const end = experimentBodyEnd(lines)
  for (let n = 0; n < end; n++) {
    const line = lines[n]
    if (frontmatter) {
      if (n > 0 && /^(---|\.\.\.)\s*$/.test(line)) frontmatter = false
      continue
    }
    if (fence) {
      if (line.trim().startsWith(fence) && !line.trim().split(fence[0]).join('')) fence = ''
      continue
    }
    fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? ''
    if (!fence && current && (topLevel ? partHeading.test(line) : /^ {0,3}###[ \t]+\S/.test(line) || boldSection.test(line))) {
      headings.push(n)
      continue
    }
    if (fence || !/^ {0,3}#{1,2}(?:\s|$)/.test(line)) continue
    const title = /^ {0,3}#{1,2}[ \t]+(.+)/.exec(line)?.[1].trim()
    let next = n + 1
    while (next < end && !lines[next].trim()) next++
    const legacyId = marker.exec(lines[next] ?? '')?.[1]
    const h1 = /^ {0,3}#[ \t]/.test(line)
    const isExperiment = !!title && (h1
      ? /^ {0,3}##[ \t]+\d+\.\d+[ \t]+(?:实验目的|实验方案|实验材料|实验过程|实验结果|分析讨论)\s*$/.test(lines[next] ?? '')
      : !!legacyId || templateLabel.test(lines[next] ?? ''))
    finish(n, isExperiment)
    if (!title || !isExperiment) continue
    topLevel = h1
    legacyMarkerLine = legacyId ? next : -1
    // Navigation keys are local to the note, including for repeated titles.
    const key = title.replace(h1 ? /^\d+\.?\s+/ : /^\d+\.\s+/, '')
    const occurrence = (occurrences.get(key) ?? 0) + 1
    occurrences.set(key, occurrence)
    current = { title, id: legacyId ?? 'section:' + occurrence + ':' + key, line: n }
  }
  finish(end)
  return sections
}

export function experimentHeadingNumbers(text: string): Map<number, string> {
  const numbers = new Map<number, string>()
  for (const section of experimentSections(text)) {
    numbers.set(section.line, String(section.ordinal))
    section.headings.forEach((line, index) => numbers.set(line, section.ordinal + '.' + (index + 1)))
  }
  return numbers
}

export function experimentNumberChanges(text: string, mode: 'auto' | 'manual' | 'external' = 'auto') {
  const numbers = experimentHeadingNumbers(text)
  if (!numbers.size) return []
  const lines = text.split(/\r?\n/)
  const changes = []
  for (const [line, number] of numbers) {
    const child = number.includes('.')
    const heading = /^ {0,3}(?:#{1,3}[ \t]+|\*\*)/.exec(lines[line])![0]
    const title = lines[line].slice(heading.length)
    const h1 = heading.trim() === '#'
    // Only an explicit repair can remove the alternating prefixes left by both plugins.
    const conflict = h1 && mode !== 'auto' && /^(\d+)(?:\.[ \t]+\1[ \t]+(?:\1\.[ \t]+\1[ \t]+)*(?:\1\.[ \t]+)?|[ \t]+\1\.[ \t]+(?:\1[ \t]+\1\.[ \t]+)*)(?=\S)/.exec(title)
    if (mode === 'external') {
      if (conflict) changes.push({ from: { line, ch: heading.length }, to: { line, ch: heading.length + conflict[0].length }, text: conflict[1] + ' ' })
      continue
    }
    if (!conflict && h1 && /^\d+[ \t]+/.test(title)) continue
    const old = conflict ? conflict[0] : (child ? /^\d+\.\d+[ \t]+/ : /^\d+\.[ \t]+/).exec(title)?.[0] ?? ''
    const prefix = number + (child ? ' ' : '. ')
    if (old === prefix) continue
    changes.push({ from: { line, ch: heading.length }, to: { line, ch: heading.length + old.length }, text: prefix })
  }
  return changes
}
