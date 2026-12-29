import { getFrontMatterInfo, setIcon, type MarkdownView } from 'obsidian'
import { t } from '@dotpm/core'
import type { ExperimentSection } from '../experimentSections'

type Point = { line: number; section: number; label: string; detail: string; root: boolean }

interface OutlineEditor {
  dom: HTMLElement
  scrollDOM: HTMLElement
  documentTop: number
  hasFocus: boolean
  state: { selection: { main: { head: number } }; doc: { lines: number; lineAt(pos: number): { number: number }; line(n: number): { from: number } } }
  lineBlockAt(pos: number): { top: number }
  lineBlockAtHeight(y: number): { from: number }
  dispatch(spec: { effects: unknown }): void
}

export function mountFloatingOutline(view: MarkdownView) {
  const cm = (view.editor as typeof view.editor & { cm?: OutlineEditor }).cm
  const host = cm?.dom.closest<HTMLElement>('.markdown-source-view')
  if (!cm || !host) return
  const win = host.ownerDocument.defaultView!
  const rail = host.createDiv('pm-toc-rail')
  const card = host.createDiv('pm-toc-card')
  const head = card.createDiv('pm-toc-head')
  const label = head.createSpan()
  const content = card.createDiv('pm-toc-content')
  const button = (container: HTMLElement, name: string, icon: string) => {
    const el = container.createEl('button', { attr: { type: 'button', 'aria-label': name } })
    setIcon(el, icon)
    return el
  }
  const pin = button(head, t('workHistory.pinOutline'), 'pin')
  const close = button(head, t('common.close'), 'x')
  let points: Point[] = [], roots: Point[] = [], marks: HTMLButtonElement[] = []
  let active = -1, hovered = -1, frame = 0, timer = 0, pinned = false
  let inset = 0
  let caret = cm.state.selection.main.head
  let followCaret = false, jumpLine = -1
  const wave = (index: number) => {
    for (const center of [hovered, index]) {
      if (center < 0) continue
      for (let i = Math.max(0, center - 3); i <= Math.min(center + 3, marks.length - 1); i++) {
        const distance = index < 0 ? 4 : Math.abs(i - index)
        if (distance > 3) marks[i].removeAttribute('data-distance')
        else marks[i].dataset.distance = String(distance)
      }
    }
    hovered = index
  }
  const hide = () => {
    win.clearTimeout(timer)
    wave(-1)
    if (!pinned) card.hidden = true
  }
  const defer = () => { win.clearTimeout(timer); timer = win.setTimeout(hide, 160) }
  const jump = (point?: Point) => {
    if (!point || point.line >= cm.state.doc.lines) return
    hide()
    const text = view.editor.getLine(point.line)
    if (!text.includes(point.label)) return
    const pos = { line: point.line, ch: text.length }
    view.editor.setCursor(pos)
    view.editor.focus()
    caret = cm.state.selection.main.head
    followCaret = true
    jumpLine = point.line
    schedule()
    const ctor = cm.constructor as unknown as { scrollIntoView?: (pos: number, opts: { y: string; yMargin: number }) => unknown }
    if (ctor.scrollIntoView) cm.dispatch({ effects: ctor.scrollIntoView(cm.state.doc.line(point.line + 1).from, { y: 'start', yMargin: 26 }) })
    else view.editor.scrollIntoView({ from: pos, to: pos }, true)
  }
  const track = () => {
    frame = 0
    if (!points.length || !cm.dom.isConnected) return
    const scroller = cm.scrollDOM
    const top = scroller.getBoundingClientRect().top - cm.documentTop
    const max = scroller.scrollHeight - scroller.clientHeight
    const bottom = max > 2 && max - scroller.scrollTop <= 2
    const doc = cm.state.doc
    // Near the end several different headings can share the same scroll position.
    const pos = followCaret ? cm.state.selection.main.head
      : bottom ? doc.line(doc.lines).from
      : cm.lineBlockAtHeight(Math.max(0, top + 12)).from
    const line = cm.state.doc.lineAt(pos).number - 1
    let i = 0
    while (i + 1 < points.length && points[i + 1].line <= line) i++
    if (active === i) return
    marks[active]?.removeAttribute('aria-current')
    content.children[active]?.removeAttribute('aria-current')
    active = i
    marks[i].setAttribute('aria-current', 'true')
    if (!pinned && !rail.matches(':hover')) {
      const mark = marks[i]
      if (mark.offsetTop < rail.scrollTop || mark.offsetTop + mark.offsetHeight > rail.scrollTop + rail.clientHeight)
        rail.scrollTop = mark.offsetTop - rail.clientHeight / 2
    }
    if (pinned) {
      const row = content.children[i] as HTMLElement
      row?.setAttribute('aria-current', 'true')
      if (row && !card.matches(':hover')) content.scrollTop = row.offsetTop - content.clientHeight / 2
    }
  }
  const schedule = () => { if (!frame) frame = win.requestAnimationFrame(track) }
  const onSelection = () => {
    if (!cm.hasFocus || caret === cm.state.selection.main.head) return
    caret = cm.state.selection.main.head
    followCaret = true
    jumpLine = -1
    schedule()
  }
  const onScroll = () => {
    const el = cm.scrollDOM
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop <= 2
    // Keep explicit navigation when the editor cannot bring the heading to the top.
    if (jumpLine >= 0 && jumpLine < cm.state.doc.lines && bottom) {
      const y = cm.lineBlockAt(cm.state.doc.line(jumpLine + 1).from).top + cm.documentTop - el.getBoundingClientRect().top
      if (y >= -2 && y < el.clientHeight) { schedule(); return }
    }
    followCaret = false
    jumpLine = -1
    schedule()
  }
  const preview = (i: number) => {
    win.clearTimeout(timer)
    wave(i)
    if (pinned) return
    const point = points[i]
    label.setText(point.label)
    content.setText(point.detail || roots[point.section].label)
    card.hidden = false
    const y = marks[i].getBoundingClientRect().top - host.getBoundingClientRect().top
    card.style.top = Math.max(inset + 6, Math.min(y - card.offsetHeight / 2, host.clientHeight - card.offsetHeight - 6)) + 'px'
  }
  const setPinned = (value: boolean) => {
    pinned = value
    card.toggleClass('is-pinned', value)
    host.toggleClass('pm-toc-pinned', value)
    pin.setAttribute('aria-pressed', String(value))
    content.empty()
    hide()
    if (!value) return
    card.style.removeProperty('top')
    card.hidden = false
    label.setText(t('workHistory.subtask') + ' ' + roots.length)
    points.forEach((point, i) => {
      const row = content.createEl('button', { text: point.label, cls: point.root ? 'is-root' : 'is-child' })
      row.onclick = () => jump(point)
      if (active === i) row.setAttribute('aria-current', 'true')
    })
  }
  pin.onclick = () => setPinned(!pinned)
  close.onclick = () => setPinned(false)
  label.onclick = () => { if (!pinned) jump(points[hovered]) }
  card.onmouseenter = () => win.clearTimeout(timer)
  card.onmouseleave = rail.onmouseleave = defer
  const size = () => {
    inset = Math.max(0, cm.scrollDOM.getBoundingClientRect().top - host.getBoundingClientRect().top)
    host.style.setProperty('--pm-toc-inset', inset + 'px')
    if (!pinned && hovered >= 0) preview(hovered)
    schedule()
  }
  let resizeFrame = 0
  const observer = new ResizeObserver(() => {
    if (!resizeFrame) resizeFrame = win.requestAnimationFrame(() => {
      resizeFrame = 0
      size()
    })
  })
  observer.observe(host)
  observer.observe(cm.scrollDOM)
  cm.scrollDOM.addEventListener('scroll', onScroll, { passive: true })
  host.ownerDocument.addEventListener('selectionchange', onSelection)
  card.hidden = true
  return {
    update(sections: ExperimentSection[]) {
      hide()
      active = -1
      points = []
      roots = []
      const doc = cm.state.doc
      const base = doc.lineAt(getFrontMatterInfo(doc.toString()).contentStart).number - 1
      sections.forEach((s, section) => {
        const lines = s.markdown.split(/\r?\n/)
        const root = { line: base + s.line, section, label: s.title, detail: s.purpose, root: true }
        roots.push(root)
        points.push(root)
        for (const [j, n] of s.headings.entries()) {
          const idx = s.sourceLines.indexOf(n)
          if (idx < 0) continue
          const label = lines[idx].replace(/^(?:#+\s+|\*\*)|\*\*$/g, '').trim()
          const stop = s.headings[j + 1] ?? s.end
          const detail = lines.slice(idx + 1, idx + 1 + Math.min(6, stop - n - 1))
            .map(x => x.replace(/^\s*[-*+]\s*(?:\[.\]\s*)?/, '').trim()).filter(Boolean).join(' · ')
          points.push({ line: base + n, section, label, detail: detail.slice(0, 150), root: false })
        }
      })
      rail.hidden = !points.length
      rail.empty()
      marks = points.map((point, i) => {
        const mark = rail.createEl('button', { cls: point.root ? 'is-root' : 'is-child', attr: { type: 'button', 'aria-label': point.label } })
        mark.onmouseenter = mark.onfocus = () => preview(i)
        mark.onblur = defer
        mark.onclick = () => jump(point)
        return mark
      })
      setPinned(pinned && !!points.length)
      track()
    },
    destroy() {
      observer.disconnect()
      win.cancelAnimationFrame(resizeFrame)
      cm.scrollDOM.removeEventListener('scroll', onScroll)
      host.ownerDocument.removeEventListener('selectionchange', onSelection)
      win.cancelAnimationFrame(frame)
      win.clearTimeout(timer)
      host.removeClass('pm-toc-pinned')
      host.style.removeProperty('--pm-toc-inset')
      rail.remove()
      card.remove()
    }
  }
}
