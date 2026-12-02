import { ProgressBar } from '#primitives/ProgressBar'
import { makeInlineEdit } from './inlineEdit'

export interface ProgressCellProps {
  value: number | Promise<number>
  color: string
  onSave: (value: number) => Promise<void>
}

export class ProgressCell {
  el: HTMLTableCellElement

  constructor(parentRow: HTMLElement, props: ProgressCellProps) {
    this.el = parentRow.createEl('td', { cls: 'pm-table-cell pm-table-cell-progress' })
    const paint = (value: number) => this.paint(value, props)
    if (typeof props.value === 'number') paint(props.value)
    else void props.value.then((value) => {
      if (this.el.isConnected) paint(value)
    })
  }

  private paint(value: number, props: ProgressCellProps): void {
    const bar = new ProgressBar(this.el).setValue(value).setColor(props.color).setShowLabel(true)
    bar.el.addEventListener('click', (e) => {
      e.stopPropagation()
      makeInlineEdit({
        container: this.el,
        display: bar.el,
        inputType: 'number',
        value: String(value),
        onSave: (v) => props.onSave(Math.max(0, Math.min(100, Math.round(parseFloat(v) || 0))))
      })
    })
  }
}
