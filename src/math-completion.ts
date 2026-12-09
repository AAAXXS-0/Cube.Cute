import { closeHistory } from '@milkdown/kit/prose/history'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { NodeSelection, Plugin, TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { createMathForm, type MathFormContent } from './math-form.ts'
import { matrixGridLimit, parseMatrix } from './math-matrix.ts'
import { searchMathSymbols, type MathChoice } from './math-symbols.ts'

interface Range { from: number; to: number }
interface MathQuery extends Range { text: string; term: string }
interface DocumentTarget { kind: 'document'; query: MathQuery }
interface FieldTarget { kind: 'field'; query: MathQuery; field: HTMLInputElement }
type MathTarget = DocumentTarget | FieldTarget

interface MathLayer {
  form: ReturnType<typeof createMathForm>
  parent?: FieldTarget
}

interface MathSession {
  doc: ProseNode
  range: Range
  layers: MathLayer[]
  original?: ProseNode
  trigger?: DocumentTarget
}

let nextMenuId = 0
const queryTail = /[#＃][MmＭｍ][\\＼]?[\p{L}\p{N}_-]{0,36}$/u

function findQuery(before: string, to: number): MathQuery | undefined {
  const match = before.match(queryTail)
  if (!match || /[#＃]/u.test(before[(match.index ?? 0) - 1] ?? '')) return
  const text = match[0]
  return { from: to - text.length, to, text, term: text.slice(2) }
}

function queryAtCursor(state: EditorState): MathQuery | undefined {
  const selection = state.selection
  const cursor = selection instanceof TextSelection ? selection.$cursor : null
  if (!cursor?.parent.inlineContent || cursor.parent.type.spec.code) return
  const before = cursor.parent.textBetween(Math.max(0, cursor.parentOffset - 40), cursor.parentOffset, '', '\uFFFC')
  const query = findQuery(before, cursor.pos)
  if (!query) return
  const { code, link } = state.schema.marks
  if ((code && state.doc.rangeHasMark(query.from, query.to, code))
    || (link && state.doc.rangeHasMark(query.from, query.to, link))) return
  return query
}

function documentTarget(state: EditorState): DocumentTarget | undefined {
  const query = queryAtCursor(state)
  return query && { kind: 'document', query }
}

function fieldTarget(field: HTMLInputElement): FieldTarget | undefined {
  const to = field.selectionEnd
  if (to === null || to !== field.selectionStart) return
  const query = findQuery(field.value.slice(Math.max(0, to - 40), to), to)
  return query && { kind: 'field', query, field }
}

function sameTarget(first?: MathTarget, second?: MathTarget): boolean {
  if (!first || !second || first.kind !== second.kind) return false
  return first.query.from === second.query.from && first.query.to === second.query.to
    && first.query.text === second.query.text
    && (first.kind === 'document' || (second.kind === 'field' && first.field === second.field))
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

export function createMathCompletion(host: HTMLElement, enabled: () => boolean, popupContainer: HTMLElement = host) {
  const doc = host.ownerDocument
  const popupHost = popupContainer
  const dialog = doc.createElement('dialog')
  const palette = doc.createElement('div')
  const forms = doc.createElement('div')
  const listId = `study-math-options-${++nextMenuId}`
  dialog.className = 'study-math-dialog'
  dialog.setAttribute('aria-label', '数学公式编辑')
  palette.className = 'study-math-popup study-math-palette'
  forms.className = 'study-math-popup study-math-forms'
  palette.hidden = forms.hidden = true
  dialog.append(forms)

  let target: MathTarget | undefined
  let dismissed: MathTarget | undefined
  let owner: HTMLElement | undefined
  let choices: MathChoice[] = []
  let list: HTMLElement | undefined
  let index = 0
  let session: MathSession | undefined
  let fieldComposing = false

  function closePalette() {
    palette.hidden = true
    palette.replaceChildren()
    for (const name of ['aria-autocomplete', 'aria-activedescendant', 'aria-controls']) owner?.removeAttribute(name)
    target = undefined
    owner = undefined
    list = undefined
  }

  function dismissPalette() {
    const current = target
    closePalette()
    dismissed = current?.kind === 'field' && activeLayer()?.form.finishSearch(current.field) ? undefined : current
  }

  function close() {
    closePalette()
    session = undefined
    fieldComposing = false
    forms.hidden = true
    forms.replaceChildren()
    if (dialog.open) dialog.close()
    if (palette.parentElement === dialog) popupHost.append(palette)
  }

  function place(popup: HTMLElement, anchor: { left: number; top: number; bottom: number }) {
    const { clientWidth, clientHeight } = doc.documentElement
    const { width, height } = popup.getBoundingClientRect()
    const left = Math.max(8, Math.min(anchor.left, clientWidth - width - 8))
    const below = anchor.bottom + 5
    const top = below + height <= clientHeight - 8 ? below : Math.max(8, anchor.top - height - 5)
    popup.style.left = `${left}px`
    popup.style.top = `${top}px`
  }

  function placePopups(view: EditorView) {
    if (view.isDestroyed) return
    if (session && !forms.hidden && session.doc === view.state.doc) place(forms, view.coordsAtPos(session.range.to))
    if (target && !palette.hidden) {
      place(palette, target.kind === 'field' ? target.field.getBoundingClientRect() : view.coordsAtPos(target.query.to))
    }
  }

  function highlight() {
    if (!list) return
    for (const [number, item] of Array.from(list.children).entries()) {
      item.setAttribute('aria-selected', String(number === index))
    }
    const selected = list.children[index]
    if (!selected) return
    owner?.setAttribute('aria-activedescendant', selected.id)
    const row = selected.getBoundingClientRect()
    const menu = list.getBoundingClientRect()
    if (row.bottom > menu.bottom) list.scrollTop += row.bottom - menu.bottom
    else if (row.top < menu.top) list.scrollTop -= menu.top - row.top
  }

  function showPalette(view: EditorView, next?: MathTarget) {
    if (!next || sameTarget(dismissed, next)) { closePalette(); return }
    if (sameTarget(target, next)) { placePopups(view); return }
    closePalette()
    dismissed = undefined
    target = next
    choices = searchMathSymbols(next.query.term)
    index = 0
    list = doc.createElement('div')
    list.id = listId
    list.className = 'study-math-options'
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', '数学符号候选')
    for (const [number, choice] of choices.entries()) {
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
      item.append(glyph, choice.label)
      list.append(item)
    }
    const hint = doc.createElement('p')
    hint.textContent = choices.length ? '↑ ↓ 或滚动浏览 · Enter 确认 · Esc 关闭' : '没有匹配的数学符号。'
    palette.replaceChildren(list, hint)
    palette.hidden = false
    owner = next.kind === 'field' ? next.field : view.dom
    owner.setAttribute('aria-controls', listId)
    owner.setAttribute('aria-autocomplete', 'list')
    placePopups(view)
    highlight()
  }

  function syncDocument(view: EditorView) {
    if (session) {
      if (session.doc === view.state.doc && enabled()) { placePopups(view); return }
      close()
    }
    if (view.composing) return
    showPalette(view, enabled() && view.hasFocus() ? documentTarget(view.state) : undefined)
  }

  function activeLayer() {
    return session?.layers.at(-1)
  }

  function pushLayer(view: EditorView, label: string, content: MathFormContent, parent?: FieldTarget) {
    if (!session) return
    closePalette()
    const previous = activeLayer()
    const editing = !!session.original && !parent
    const form = createMathForm(doc, view.state.schema, label, content, {
      editing,
      nested: !!parent,
      original: editing ? session.original?.attrs.value : undefined,
    })
    const layer = { form, parent }
    if (previous) previous.form.element.hidden = true
    session.layers.push(layer)
    forms.append(form.element)
    forms.hidden = false
    form.submit.addEventListener('click', () => submitLayer(view))
    form.cancel.addEventListener('click', () => cancelLayer(view))
    form.render()
    if (!dialog.open) {
      dialog.append(palette)
      dialog.showModal()
    }
    placePopups(view)
    form.focus()
  }

  function resumeField(view: EditorView, parent: FieldTarget, latex?: string) {
    const { field, query } = parent
    if (activeLayer()?.form.finishSearch(field, latex)) {
      dismissed = undefined
      placePopups(view)
      return
    }
    if (latex !== undefined) field.setRangeText(latex, query.from, query.to, 'end')
    const caret = latex === undefined ? query.to : query.from + latex.length
    field.focus()
    field.setSelectionRange(caret, caret)
    activeLayer()?.form.render()
    showPalette(view, fieldTarget(field))
    placePopups(view)
  }

  function cancelLayer(view: EditorView) {
    const layer = activeLayer()
    if (!session || !layer) return
    dismissed = layer.parent ?? session.trigger
    if (!layer.parent) {
      close()
      view.focus()
      return
    }
    closePalette()
    session.layers.pop()
    layer.form.element.remove()
    activeLayer()?.form.element.removeAttribute('hidden')
    resumeField(view, layer.parent)
  }

  function submitLayer(view: EditorView) {
    const layer = activeLayer()
    if (!session || !layer || fieldComposing) return
    if (session.doc !== view.state.doc || !enabled()) { close(); return }
    const latex = layer.form.render()
    if (!latex) { placePopups(view); return }
    if (layer.parent) {
      closePalette()
      session.layers.pop()
      layer.form.element.remove()
      activeLayer()?.form.element.removeAttribute('hidden')
      resumeField(view, layer.parent, latex)
      return
    }
    const { range, original } = session
    close()
    if (!original) insertVisualMath(view, { glyph: '', latex }, range)
    else if (latex !== original.attrs.value) {
      const tr = closeHistory(view.state.tr).setNodeAttribute(range.from, 'value', latex)
      view.dispatch(tr)
      view.dispatch(closeHistory(view.state.tr))
    }
    view.focus()
  }

  function choose(view: EditorView, choice: MathChoice) {
    const selected = target
    if (!selected) return
    const live = selected.kind === 'field' ? fieldTarget(selected.field) : documentTarget(view.state)
    if (!sameTarget(selected, live)) { closePalette(); return }
    if (!choice.template) {
      closePalette()
      if (selected.kind === 'field') resumeField(view, selected, choice.latex ?? choice.glyph)
      else {
        insertVisualMath(view, choice, selected.query)
        view.focus()
      }
      return
    }
    const content: MathFormContent = choice.template === 'matrix'
      ? { matrix: parseMatrix(choice.latex ?? '') ?? { environment: 'pmatrix', cells: [['a', 'b'], ['c', 'd']] } }
      : { fields: choice.template }
    if (selected.kind === 'document') {
      session = { doc: view.state.doc, range: selected.query, layers: [], trigger: selected }
      pushLayer(view, choice.label, content)
    } else pushLayer(view, choice.label, content, selected)
  }

  function openExisting(view: EditorView, position: number, node: ProseNode) {
    if (!enabled() || !view.editable) return false
    close()
    const range = { from: position, to: position + node.nodeSize }
    const { doc } = view.state
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, range.to)))
    session = { doc, range, layers: [], original: node }
    const value: string = node.attrs.value
    const matrix = parseMatrix(value)
    if (matrix && matrix.cells.length <= matrixGridLimit && matrix.cells[0].length <= matrixGridLimit) {
      pushLayer(view, '编辑矩阵', { matrix })
    } else pushLayer(view, '编辑公式', { expression: value })
    return true
  }

  function paletteKey(view: EditorView, event: KeyboardEvent): boolean {
    if (!target || palette.hidden) return false
    if (event.key === 'Escape') {
      event.preventDefault()
      dismissPalette()
      return true
    }
    if (!choices.length) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      index = (index + (event.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length
      highlight()
      return true
    }
    if (event.key !== 'Enter') return false
    event.preventDefault()
    choose(view, choices[index])
    return true
  }

  const plugin = $prose(() => new Plugin({
    props: {
      handleClickOn(view, _pos, node, nodePos, event, direct) {
        return direct && node.type.name === 'math_inline' && event.button === 0
          && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && openExisting(view, nodePos, node)
      },
      handleDOMEvents: {
        focus(view) { syncDocument(view); return false },
        blur() { if (!session) closePalette(); return false },
        compositionend(view) {
          queueMicrotask(() => { if (!view.isDestroyed) syncDocument(view) })
          return false
        },
        keydown(view, event) {
          if (composing(event) || view.composing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
          if (paletteKey(view, event)) return true
          const { selection } = view.state
          if (event.key !== 'Enter' || !(selection instanceof NodeSelection) || selection.node.type.name !== 'math_inline') return false
          if (!openExisting(view, selection.from, selection.node)) return false
          event.preventDefault()
          return true
        },
      },
    },
    view(view) {
      const events = new AbortController()
      const options = { signal: events.signal }
      function syncField(element: EventTarget | null) {
        if (!fieldComposing && element instanceof HTMLInputElement && element.hasAttribute('data-math-field')) {
          showPalette(view, fieldTarget(element))
        } else closePalette()
      }
      function repaint(event: Event) {
        if (fieldComposing) return
        dismissed = undefined
        activeLayer()?.form.render()
        syncField(event.target)
        placePopups(view)
      }
      palette.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Element && event.target.closest('[data-math-option]')) event.preventDefault()
      }, options)
      palette.addEventListener('click', (event) => {
        if (!(event.target instanceof Element)) return
        const button = event.target.closest<HTMLButtonElement>('[data-math-option]')
        const choice = button && choices[Number(button.dataset.mathOption)]
        if (choice) choose(view, choice)
      }, options)
      dialog.addEventListener('pointerdown', (event) => {
        if (event.target === dialog) event.preventDefault()
      }, options)
      dialog.addEventListener('cancel', (event) => {
        event.preventDefault()
        if (fieldComposing || view.composing) return
        if (target) dismissPalette()
        else cancelLayer(view)
      }, options)
      forms.addEventListener('focusin', (event) => syncField(event.target), options)
      forms.addEventListener('click', (event) => {
        if (event.target instanceof HTMLInputElement) syncField(event.target)
      }, options)
      forms.addEventListener('input', repaint, options)
      forms.addEventListener('change', repaint, options)
      forms.addEventListener('compositionstart', () => { fieldComposing = true; closePalette() }, options)
      forms.addEventListener('compositionend', (event) => { fieldComposing = false; repaint(event) }, options)
      forms.addEventListener('keyup', (event) => {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) syncField(event.target)
      }, options)
      forms.addEventListener('keydown', (event) => {
        if (fieldComposing || composing(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        if (paletteKey(view, event)) return
        if (event.key === 'Escape') {
          event.preventDefault()
          if (!(event.target instanceof HTMLInputElement && activeLayer()?.form.finishSearch(event.target))) cancelLayer(view)
          else placePopups(view)
        } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !target
          && !event.target.hasAttribute('data-math-lookup')) {
          event.preventDefault()
          submitLayer(view)
        }
      }, options)
      window.addEventListener('resize', () => placePopups(view), options)
      window.addEventListener('scroll', () => placePopups(view), { ...options, capture: true, passive: true })
      popupHost.append(dialog, palette)
      return {
        update(editorView, previous) {
          if (editorView.state.doc !== previous.doc) dismissed = undefined
          syncDocument(editorView)
        },
        destroy() {
          events.abort()
          close()
          dialog.remove()
          palette.remove()
          dismissed = undefined
        },
      }
    },
  }))

  function active(view: EditorView): boolean {
    if (!enabled()) return false
    if (session?.doc === view.state.doc) return true
    const trigger = view.hasFocus() ? documentTarget(view.state) : undefined
    return !!trigger && !sameTarget(dismissed, trigger)
  }

  function contains(node: EventTarget | null): boolean {
    return node instanceof Node && (dialog.contains(node) || palette.contains(node) || forms.contains(node))
  }

  return { plugin, active, close, contains, isEditing: () => !!session || dialog.open }
}
