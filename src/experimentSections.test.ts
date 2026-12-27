import { describe, expect, it } from 'vitest'
import type { Editor } from 'obsidian'
import { experimentNumberChanges, experimentHeadingNumbers, experimentSections, experimentTemplate, insertExperiment } from './experimentSections'
import { timelineNoteChecklist } from './views/gantt/timelineDates'
import { checklistHistoryEvents } from './views/gantt/workHistory'

describe('single-note experiments', () => {
  it('keeps Header Enhancer titles stable and preserves the section key', () => {
    const external = experimentTemplate('核对', 1, true)
    expect(external.startsWith('# 1 核对\n')).toBe(true)
    expect(experimentNumberChanges(external)).toEqual([])
    expect(experimentSections(external)[0].id).toBe(experimentSections(experimentTemplate('核对'))[0].id)
    expect(experimentNumberChanges(external.replace('# 1 ', '# 2026 '))).toEqual([])
  })

  it('only collapses alternating duplicates on explicit repair, without consuming a numeric title', () => {
    const body = experimentTemplate('2026 核对', 2, true)
    const bad = body.replace('# 2 ', '# 2 2. 2 2. 2 2. ')
    expect(experimentNumberChanges(bad, 'external')).toEqual([{from:{line:0,ch:2},to:{line:0,ch:17},text:'2 '}])
    expect(experimentNumberChanges(body, 'external')).toEqual([])
    expect(experimentNumberChanges(bad).some(c=>c.from.line===0)).toBe(false)
    expect(experimentNumberChanges(bad, 'manual')[0].text).toBe('1. ')
    for (const prefix of ['2. 2 2. 2 2. 2 ', '2. 2 2. 2 2. 2 2. ']) {
      const note = body.replace('# 2 ', '# ' + prefix)
      expect(experimentNumberChanges(note, 'external')).toEqual([{from:{line:0,ch:2},to:{line:0,ch:2+prefix.length},text:'2 '}])
    }
  })
  it('keeps source positions across plain templates and legacy markers', () => {
    const text = '## A\n**1.1 实验目的**\n---\n## B\n<!-- pm:experiment b -->\ntext'
    const [a, b] = experimentSections(text)
    expect(a).toMatchObject({ title: 'A', sourceLines: [0, 1], markdown: '## A\n**1.1 实验目的**' })
    expect(b).toMatchObject({ title: 'B', id: 'b', sourceLines: [3, 5], markdown: '## B\ntext' })
  })

  it('tracks repeated names across blank line removal without hidden code', () => {
    const body = experimentTemplate('A') + '\n---\n' + experimentTemplate('A', 2)
    const sections = experimentSections(body)
    expect(sections).toHaveLength(2)
    expect(sections[0].id).not.toEqual(sections[1].id)
    expect(experimentSections(body.replace('A\n', 'A\n\n')).map(s => s.id)).toEqual(sections.map(s => s.id))
    expect(sections[1].headings).toHaveLength(6)
  })

  it('reads multi-line purposes without leaking the next block or another experiment', () => {
    const first = experimentTemplate('A').replace('- ', '- 第一行\n\n- 第二行')
    const text = first + '\n---\n' + experimentTemplate('B', 2) + '\n---\n## C\n<!-- pm:experiment c -->\n### 实验目的\n旧版内容\n### 实验方案\n其他内容'
    expect(experimentSections(text).map(section => section.purpose)).toEqual(['第一行 第二行', '', '旧版内容'])
    expect(experimentSections('## A\n**1.2 实验方案**\n方案')[0].purpose).toBe('')
  })

  it('provides a title and six sections for every insertion', () => {
    const body = experimentTemplate('比较')
    expect(body).not.toContain('pm:experiment')
    expect(body).toContain('# 1. 比较\n## 1.1 实验目的\n- ')
    expect(body).not.toContain('- [ ]')
    expect(body.split('\n').slice(1)).toEqual([
      '## 1.1 实验目的', '- ', '## 1.2 实验方案', '- ', '## 1.3 实验材料', '- ',
      '## 1.4 实验过程', '- ', '## 1.5 实验结果', '- ', '## 1.6 分析讨论', '- '
    ])
    expect(experimentSections(body)[0].purpose).toBe('')
    expect(experimentNumberChanges(body)).toEqual([])
  })

  it('renumbers H1 and H2 without absorbing ordinary headings or legacy experiments', () => {
    const text = experimentTemplate('A', 3) + '\n\n---\n\n## 2. B\n**2.1 实验目的**\n原文\n# Notes\n## Details'
    expect(experimentSections(text).map(s => s.headings.length)).toEqual([6, 1])
    const edits = experimentNumberChanges(text)
    expect(edits.map(e => e.text)).toEqual(['1. ', '1.1 ', '1.2 ', '1.3 ', '1.4 ', '1.5 ', '1.6 '])
    expect(edits.map(e => e.from.ch)).toEqual([2, 3, 3, 3, 3, 3, 3])
  })

  it('keeps legacy headings and ignores ordinary emphasis and fenced labels', () => {
    const note = ['## A','<!-- pm:experiment a -->','**实验目的**','**备注**','~~~','**1.4 示例**','~~~','### 1.2 实验方案','**1.3 实验材料**'].join('\n')
    expect([...experimentHeadingNumbers(note)]).toEqual([[0,'1'],[2,'1.1'],[7,'1.2'],[8,'1.3']])
    expect(experimentNumberChanges(note).at(-1)).toEqual({from:{line:2,ch:2},to:{line:2,ch:2},text:'1.1 '})
  })

  it('separates sections without including the divider in the previous review', () => {
    const lines = ['## A', '<!-- pm:experiment abc -->', '### 实验结果', 'test', '', 'Project: [[A]]']
    let selected = -1
    const editor = {
      getValue: () => lines.join('\n'),
      replaceRange: (value: string, pos: { line: number }) => {
        lines.splice(pos.line, 1, ...(lines[pos.line] + value).split('\n'))
      },
      setSelection: (from: { line: number }) => { selected = from.line },
      focus() {}, scrollIntoView() {}
    } as unknown as Editor
    insertExperiment(editor, 'B')
    const sections = experimentSections(editor.getValue())
    expect(lines.filter(line => line === '---')).toHaveLength(1)
    expect(lines[selected]).toBe('# 2. B')
    expect(sections[0].markdown).not.toContain('---')
    expect(sections[1].markdown).not.toContain('Project:')
  })

  it('numbers only marked experiments and their headings in document order', () => {
    const first = ['## A', '<!-- pm:experiment a -->', '### One', '~~~', '### Sample', '~~~', '### Two']
    const second = ['## B', '<!-- pm:experiment b -->', '### Three']
    expect([...experimentHeadingNumbers([...first, ...second, '## Notes', '### Extra'].join('\n'))])
      .toEqual([[0,'1'], [2,'1.1'], [6,'1.2'], [7,'2'], [9,'2.1']])
    expect(experimentHeadingNumbers([...second, ...first].join('\n')).get(5)).toBe('2.1')
  })

  it('renumbers only the prefixes after moving a section and is idempotent', () => {
    const note = experimentTemplate('B', 2) + '\n---\n' + experimentTemplate('A')
    const lines = note.split('\n')
    for (const {from, to, text} of experimentNumberChanges(note)) {
      const line = lines[from.line]
      lines[from.line] = line.slice(0, from.ch) + text + line.slice(to.ch)
    }
    const result = lines.join('\n')
    expect(result).toBe(experimentTemplate('B') + '\n---\n' + experimentTemplate('A', 2))
    expect(experimentNumberChanges(result)).toEqual([])
  })

  it('ignores unmarked headings, fenced samples, frontmatter and generated links', () => {
    const text = ['---','## YAML','<!-- pm:experiment y -->','---','~~~','## Example','<!-- pm:experiment x -->','~~~',
      '## Title','<!-- pm:experiment abc -->','### Notes','first','## Other','not part of Title',
      '## Title','<!-- pm:experiment def -->','second','Project: [[A]]','## Subtasks','- [ ] [[Child]]'].join('\r\n')
    const result = experimentSections(text)
    expect(result.map(s => s.id)).toEqual(['abc','def'])
    expect(result[0].sourceLines).toEqual([8,10,11])
    expect(result[1].markdown).toBe('## Title\nsecond')
  })

  it('keeps identically named records in their own sections and leaves ordinary records alone', () => {
    const check = '- [x] 观察 完成 @ 2026-12-22 10:20'
    const note = ['## 标题','<!-- pm:experiment first -->',check,'    内容一','## 标题','<!-- pm:experiment second -->',check,'    内容二','## 普通标题',check].join('\n')
    const events = checklistHistoryEvents(timelineNoteChecklist(note), [], { path: 'file.md', taskId: 't' }, 'file.md', experimentSections(note))
    expect(events.map(e => e.experiment?.id)).toEqual(['first','second',undefined])
    expect(events[0].experiment?.markdown).not.toContain('内容二')
    expect(events[1].details?.markdown.trim()).toBe('内容二')
  })
})
