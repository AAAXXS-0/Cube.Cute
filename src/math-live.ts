import { MathfieldElement } from 'mathlive'
import 'mathlive/fonts.css'

MathfieldElement.fontsDirectory = null
MathfieldElement.soundsDirectory = null

interface MathLiveActions {
  change(value: string): void
  search(): void
  cancel(): void
  save(): void
}

function moveMatrixCell(field: MathfieldElement, backwards: boolean): boolean {
  const root = field.shadowRoot
  const bounds = field.getElementInfo(field.position)?.bounds
  const caret = root?.querySelector('.ML__caret, .ML__text-caret') ?? (bounds
    ? root?.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2) : undefined)
  const table = caret?.closest('.ML__mtable')
  if (!table || !caret) return false

  // MathLive lays out a matrix as vertical stacks of cells. Traverse those stacks by row.
  const cells = Array.from(table.children).flatMap((column, col) => {
    if (!column.matches('[class*="col-align-"]')) return []
    const stack = column.querySelector(':scope > .ML__vlist-t > .ML__vlist-r:first-child > .ML__vlist')
    return Array.from(stack?.children ?? [], (element, row) => ({ element, row, col }))
  }).sort((a, b) => a.row - b.row || a.col - b.col)
  const index = cells.findIndex(({ element }) => element.contains(caret))
  const next = index < 0 ? undefined : cells[index + (backwards ? -1 : 1)]
  const content = next?.element.lastElementChild
  if (!content) return false
  const rect = content.getBoundingClientRect()
  const offset = field.getOffsetFromPoint(rect.right - Math.min(1, rect.width / 2), rect.top + rect.height / 2, { bias: 1 })
  if (offset < 0) return false
  field.position = offset
  return true
}

export function createMathLiveField(actions: MathLiveActions): MathfieldElement {
  const field = new MathfieldElement()
  field.className = 'study-math-live'
  field.setAttribute('aria-label', '可视公式')
  field.mathVirtualKeyboardPolicy = 'manual'
  field.addEventListener('mount', () => { field.menuItems = [] }, { once: true })
  let pendingHash = false

  function typeHash() {
    if (!pendingHash) return
    pendingHash = false
    field.insert('\\#', { format: 'latex', selectionMode: 'after' })
  }

  field.addEventListener('input', () => actions.change(field.getValue()))
  field.addEventListener('blur', typeHash)
  field.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey
    if (pendingHash && plain && /^[mMｍＭ]$/u.test(event.key)) {
      pendingHash = false
      event.preventDefault()
      event.stopPropagation()
      actions.search()
      return
    }
    if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Meta' || event.key === 'Alt') return
    if (event.key === 'Escape') {
      pendingHash = false
      event.preventDefault()
      event.stopPropagation()
      actions.cancel()
      return
    }
    typeHash()
    if (plain && /^[#＃]$/u.test(event.key)) {
      pendingHash = true
      event.preventDefault()
      event.stopPropagation()
    } else if (plain && event.key === 'Tab' && field.mode === 'math' && moveMatrixCell(field, event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
    } else if (event.key === 'Enter' && !event.shiftKey && field.mode === 'math') {
      event.preventDefault()
      event.stopPropagation()
      actions.save()
    }
  }, { capture: true })
  return field
}
