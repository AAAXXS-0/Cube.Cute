import { closeHistory } from '@milkdown/kit/prose/history'
import { DOMSerializer, type Node as ProseNode } from '@milkdown/kit/prose/model'
import { Plugin, TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { searchMathSymbols, type MathChoice } from './math-symbols.ts'

interface Range {
  from: number
  to: number
}

interface MathQuery extends Range {
  text: string
  term: string
}

let nextMenuId = 0
const queryTail = /[#＃][MmＭｍ][\\＼]?[\p{L}\p{N}_-]{0,36}$/u

function queryAtCursor(state: EditorState): MathQuery | undefined {
  const selection = state.selection
  const cursor = selection instanceof TextSelection ? selection.$cursor : null
  if (!cursor?.parent.inlineContent || cursor.parent.type.spec.code) return
  const start = Math.max(0, cursor.parentOffset - 40)
  const before = cursor.parent.textBetween(start, cursor.parentOffset, '', '\uFFFC')
  const match = before.match(queryTail)
  if (!match || /[#＃]/u.test(before[(match.index ?? 0) - 1] ?? '')) return
  const text = match[0]
  const from = cursor.pos - text.length
  const to = cursor.pos
  const { code, link } = state.schema.marks
  if ((code && state.doc.rangeHasMark(from, to, code)) || (link && state.doc.rangeHasMark(from, to, link))) return
  return { from, to, text, term: text.slice(2) }
}

function sameQuery(first?: MathQuery, second?: MathQuery): boolean {
  return !!first && !!second && first.from === second.from && first.to === second.to && first.text === second.text
}

function composing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229
}

export function insertVisualMath(view: EditorView, { glyph, latex }: Pick<MathChoice, 'glyph' | 'latex'>, range?: Range) {
  const { state } = view
  const tr = closeHistory(state.tr)
  if (range) tr.setSelection(TextSelection.create(tr.doc, range.from, range.to))
  const { parent } = tr.selection.$from
  if (latex && parent.inlineContent && !parent.type.spec.code) {
    tr.replaceSelectionWith(state.schema.nodes.math_inline.create({ value: latex }), false)
  } else tr.insertText(latex ? `$${latex}$` : glyph)
  view.dispatch(tr.scrollIntoView())
  if (range) view.dispatch(closeHistory(view.state.tr))
}

export function createMathCompletion(host: HTMLElement, enabled: () => boolean) {
  const doc = host.ownerDocument
  const popup = doc.createElement('div')
  const listId = `study-math-options-${++nextMenuId}`
  popup.className = 'study-math-popup'
  popup.hidden = true

  let activeView: EditorView | undefined
  let query: MathQuery | undefined
  let dismissed: MathQuery | undefined
  let choices: MathChoice[] = []
  let index = 0
  let list: HTMLElement | undefined
  let templateDoc: ProseNode | undefined

  function close() {
    popup.hidden = true
    popup.replaceChildren()
    activeView?.dom.removeAttribute('aria-autocomplete')
    activeView?.dom.removeAttribute('aria-activedescendant')
    activeView?.dom.removeAttribute('aria-controls')
    query = undefined
    list = undefined
    templateDoc = undefined
  }

  function dismiss(view: EditorView) {
    dismissed = query
    close()
    view.focus()
  }

  function place(view: EditorView) {
    if (popup.hidden || !query || view.isDestroyed) return
    const cursor = view.coordsAtPos(query.to)
    const { clientWidth, clientHeight } = doc.documentElement
    const { width, height } = popup.getBoundingClientRect()
    const left = Math.max(8, Math.min(cursor.left, clientWidth - width - 8))
    const below = cursor.bottom + 5
    const top = below + height <= clientHeight - 8 ? below : Math.max(8, cursor.top - height - 5)
    popup.style.left = `${left}px`
    popup.style.top = `${top}px`
  }

  function highlight(view: EditorView) {
    if (!list) return
    for (const [number, item] of Array.from(list.children).entries()) {
      item.setAttribute('aria-selected', String(number === index))
    }
    const selected = list.children[index]
    if (!selected) return
    view.dom.setAttribute('aria-activedescendant', selected.id)
    const row = selected.getBoundingClientRect()
    const menu = list.getBoundingClientRect()
    if (row.bottom > menu.bottom) list.scrollTop += row.bottom - menu.bottom
    else if (row.top < menu.top) list.scrollTop -= menu.top - row.top
  }

  function sync(view: EditorView) {
    if (templateDoc === view.state.doc && sameQuery(query, queryAtCursor(view.state)) && enabled()) { place(view); return }
    if (view.composing) return
    const next = enabled() && view.hasFocus() ? queryAtCursor(view.state) : undefined
    if (!next || sameQuery(dismissed, next)) { close(); return }
    if (sameQuery(query, next) && !popup.hidden && list) { place(view); return }

    query = next
    dismissed = undefined
    templateDoc = undefined
    choices = searchMathSymbols(next.term)
    index = 0
    list = doc.createElement('div')
    list.id = listId
    list.className = 'study-math-options'
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', '数学符号候选')
    list.replaceChildren(...choices.map((choice, number) => {
      const item = doc.createElement('button')
      item.type = 'button'
      item.tabIndex = -1
      item.id = `${listId}-${number}`
      item.setAttribute('role', 'option')
      item.dataset.mathOption = String(number)
      const glyph = doc.createElement('span')
      glyph.className = 'study-symbol-glyph'
      glyph.setAttribute('aria-hidden', 'true')
      glyph.textContent = choice.glyph
      const label = doc.createElement('span')
      label.textContent = choice.label
      item.append(glyph, label)
      return item
    }))
    const hint = doc.createElement('p')
    hint.textContent = choices.length ? '↑ ↓ 选择 · Enter 确认 · Esc 关闭' : '没有匹配的数学符号。'
    popup.replaceChildren(list, hint)
    popup.hidden = false
    view.dom.setAttribute('aria-controls', listId)
    view.dom.setAttribute('aria-autocomplete', 'list')
    view.dom.removeAttribute('aria-activedescendant')
    place(view)
    highlight(view)
  }

  function apply(view: EditorView, choice: Pick<MathChoice, 'glyph' | 'latex'>, anchor: MathQuery) {
    if (!enabled() || !sameQuery(anchor, queryAtCursor(view.state))
      || (templateDoc && templateDoc !== view.state.doc)) { dismiss(view); return }
    close()
    insertVisualMath(view, choice, anchor)
    view.focus()
  }

  function choose(view: EditorView, choice: MathChoice) {
    if (!query || !sameQuery(query, queryAtCursor(view.state))) { dismiss(view); return }
    const anchor = query
    if (!choice.template) { apply(view, choice, anchor); return }
    const template = choice.template

    templateDoc = view.state.doc
    list = undefined
    view.dom.removeAttribute('aria-activedescendant')
    view.dom.removeAttribute('aria-controls')
    view.dom.removeAttribute('aria-autocomplete')
    const form = doc.createElement('form')
    form.className = 'study-math-template'
    form.setAttribute('aria-label', choice.label)
    const title = doc.createElement('strong')
    title.textContent = choice.label
    form.append(title)
    const inputs = template.fields.map(({ label, value }) => {
      const field = doc.createElement('label')
      field.textContent = label
      const input = doc.createElement('input')
      input.type = 'text'
      input.value = value
      input.maxLength = 240
      input.spellcheck = false
      input.autocomplete = 'off'
      input.addEventListener('focus', () => input.select())
      field.append(input)
      form.append(field)
      return input
    })
    const preview = doc.createElement('div')
    preview.className = 'study-math-template-preview'
    const help = doc.createElement('p')
    const submit = doc.createElement('button')
    submit.type = 'button'
    submit.textContent = '插入公式'
    form.append(preview, help, submit)

    function render(): string | undefined {
      const values = inputs.map((input) => input.value.trim())
      const latex = template.latex(values)
      const { schema } = view.state
      const formula = schema.nodes.math_inline.create({ value: latex })
      preview.replaceChildren(DOMSerializer.fromSchema(schema).serializeNode(formula))
      const valid = values.every(Boolean) && !preview.querySelector('.katex-error')
      help.textContent = valid ? 'Tab 切换字段 · Enter 插入 · Esc 关闭' : '请填写各项，并检查公式输入。'
      place(view)
      return valid ? latex : undefined
    }

    let fieldComposing = false
    form.addEventListener('compositionstart', () => { fieldComposing = true })
    form.addEventListener('compositionend', () => { fieldComposing = false; render() })
    form.addEventListener('input', () => { if (!fieldComposing) render() })
    function submitFormula() {
      if (fieldComposing) return
      const latex = render()
      if (latex) apply(view, { glyph: choice.glyph, latex }, anchor)
    }
    submit.addEventListener('click', submitFormula)
    form.addEventListener('submit', (event) => event.preventDefault())
    form.addEventListener('keydown', (event) => {
      if (composing(event) || fieldComposing || !['Escape', 'Enter'].includes(event.key)) return
      event.preventDefault()
      if (event.key === 'Escape') dismiss(view)
      else submitFormula()
    })
    popup.replaceChildren(form)
    render()
    inputs[0]?.focus()
  }

  const plugin = $prose(() => new Plugin({
    props: {
      handleDOMEvents: {
        focus(view) { sync(view); return false },
        blur(_view, event) {
          if (!(event.relatedTarget instanceof Node && popup.contains(event.relatedTarget))) close()
          return false
        },
        compositionend(view) {
          queueMicrotask(() => { if (!view.isDestroyed) sync(view) })
          return false
        },
        keydown(view, event) {
          if (!query || !list || popup.hidden || composing(event) || view.composing
            || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
          if (event.key === 'Escape') {
            event.preventDefault()
            dismiss(view)
            return true
          }
          if (!choices.length) return false
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            index = (index + (event.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length
            highlight(view)
            return true
          }
          if (event.key !== 'Enter') return false
          event.preventDefault()
          choose(view, choices[index])
          return true
        },
      },
    },
    view(view) {
      activeView = view
      const events = new AbortController()
      const options = { signal: events.signal }
      popup.addEventListener('pointerdown', (event) => {
        if (list && event.target instanceof Element && event.target.closest('[data-math-option]')) event.preventDefault()
      }, options)
      popup.addEventListener('click', (event) => {
        if (!(event.target instanceof Element)) return
        const button = event.target.closest<HTMLButtonElement>('[data-math-option]')
        const choice = button && choices[Number(button.dataset.mathOption)]
        if (choice) choose(view, choice)
      }, options)
      popup.addEventListener('focusout', (event) => {
        if (!(event.relatedTarget instanceof Node && popup.contains(event.relatedTarget))) close()
      }, options)
      window.addEventListener('resize', () => place(view), options)
      window.addEventListener('scroll', () => place(view), { ...options, capture: true, passive: true })
      host.append(popup)
      return {
        update(editorView, previous) {
          if (editorView.state.doc !== previous.doc) dismissed = undefined
          sync(editorView)
        },
        destroy() {
          events.abort()
          close()
          popup.remove()
          activeView = undefined
          dismissed = undefined
        },
      }
    },
  }))

  function active(view: EditorView): boolean {
    if (!enabled()) return false
    if (templateDoc && templateDoc === view.state.doc) return true
    const next = view.hasFocus() ? queryAtCursor(view.state) : undefined
    return !!next && !sameQuery(dismissed, next)
  }

  return { plugin, active, close }
}
