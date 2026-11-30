import { Plugin } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'

interface OutlineHeading {
  text: string
  level: number
  pos: number
}

export function createNoteOutline(outline: HTMLDetailsElement, enabled: () => boolean, events: AddEventListenerOptions) {
  const document = outline.ownerDocument
  const summary = outline.querySelector('summary')!
  const list = outline.querySelector('ul')!
  let headings: OutlineHeading[] = []
  let view: EditorView | undefined

  function refresh() {
    outline.hidden = !enabled() || headings.length === 0
    if (outline.hidden) outline.open = false
  }

  function render(view: EditorView) {
    const next: OutlineHeading[] = []
    view.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'heading') return !node.inlineContent
      const text = node.textBetween(0, node.content.size, '', (child) =>
        child.type.name === 'math_inline' ? child.attrs.value : '').trim()
      if (text) next.push({ text, level: node.attrs.level, pos })
      return false
    })
    const unchanged = headings.length === next.length && headings.every(({ text, level }, index) =>
      next[index].text === text && next[index].level === level)
    headings = next
    refresh()
    if (unchanged) return
    const lowestLevel = Math.min(...headings.map(({ level }) => level))
    list.replaceChildren(...headings.map(({ text, level }, index) => {
      const item = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = text
      button.dataset.outlineIndex = String(index)
      button.style.setProperty('--outline-indent', String((level - lowestLevel) * 12) + 'px')
      item.append(button)
      return item
    }))
  }

  outline.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && view?.hasFocus() && event.target instanceof Element
      && event.target.closest('button, summary')) event.preventDefault()
  }, events)
  list.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return
    const button = event.target.closest<HTMLButtonElement>('[data-outline-index]')
    const heading = button && headings[Number(button.dataset.outlineIndex)]
    const target = heading && view?.nodeDOM(heading.pos)
    if (!(target instanceof HTMLElement)) return
    const restoreFocus = document.activeElement === button
    outline.open = false
    if (restoreFocus) summary.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' })
  }, events)
  outline.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !outline.open) return
    outline.open = false
    summary.focus({ preventScroll: true })
    event.preventDefault()
  }, events)
  document.addEventListener('pointerdown', (event) => {
    if (outline.open && event.target instanceof Node && !outline.contains(event.target)) outline.open = false
  }, events)

  const plugin = $prose(() => new Plugin({
    view(editorView) {
      view = editorView
      render(editorView)
      return {
        update(editorView, previous) {
          if (editorView.state.doc !== previous.doc) render(editorView)
        },
        destroy() { view = undefined },
      }
    },
  }))
  return { plugin, refresh }
}
