import { closeHistory } from '@milkdown/kit/prose/history'
import { DOMSerializer, type Node as ProseNode } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import {
  canPlaceReference, referenceBoundary, referenceCandidates, referenceId, referenceLabel, referenceLink, referenceSources,
  removeCopiedAnchors, sourceRange, type ReferenceCandidate, type ReferenceRange,
} from './note-reference-model.ts'

interface Query extends ReferenceRange { keyword: string }
interface Session {
  mode: 'typing' | 'search' | 'select'
  doc: ProseNode
  insertion: ReferenceRange
  keyword: string
}
interface OpenLink { element: HTMLAnchorElement; source?: ReferenceRange }

export interface ExternalReferenceCandidate {
  id: string
  label: string
  preview: string
  ref: {
    kind: 'source' | 'node' | 'route' | 'record' | 'exam_item' | 'board'
    id: string
    revision: number
    locator?: Record<string, unknown>
  }
}

export interface NoteReferencesOptions {
  popupContainer?: HTMLElement
  externalReferences?: (keyword: string) => Promise<readonly ExternalReferenceCandidate[]>
  onSelectExternalReference?: (candidate: ExternalReferenceCandidate) => void
}

type ChoiceEntry =
  | { kind: 'local'; candidate: ReferenceCandidate }
  | { kind: 'external'; candidate: ExternalReferenceCandidate }

const highlightKey = new PluginKey<DecorationSet>('study-reference-highlight')
const inlineQuery = /[@＠]([^@＠#＃\uFFFC\n\r。！？；，、：]{0,60})$/u
const inlineQueryWithHash = /[@＠]([^@＠\uFFFC\n\r。！？；，、：]{0,60})$/u
let nextOptionsId = 0

export function upgradeReferenceLabels(view: EditorView) {
  const { state } = view
  const tr = state.tr
  let sources: ReturnType<typeof referenceSources> | undefined
  state.doc.descendants((node, pos) => {
    if (node.type.name !== referenceLink.node.id || node.attrs.label !== '@原句') return
    sources ??= referenceSources(state.doc)
    const range = sources.get(node.attrs.id)
    const label = range ? referenceLabel(state.doc, range) : '@出处缺失'
    tr.setNodeAttribute(pos, 'label', label)
  })
  if (!tr.docChanged) return false
  view.dispatch(tr.setMeta('addToHistory', false))
  return true
}

function queryAtCursor(state: EditorState, allowHash = false): Query | undefined {
  const { doc, selection } = state
  const cursor = selection instanceof TextSelection ? selection.$cursor : null
  if (!cursor || !canPlaceReference(doc, cursor.pos)) return
  const { parent, parentOffset, pos } = cursor
  const before = parent.textBetween(0, parentOffset, '', '\uFFFC')
  const match = before.slice(-62).match(allowHash ? inlineQueryWithHash : inlineQuery)
  if (!match) return
  const at = before.length - match[0].length
  const prefix = before.slice(0, at)
  // Keep common emails, inline code, and math as literal text.
  if (/[\p{Script=Latin}\p{N}_%+@＠/\\-]$/u.test(prefix)) return
  const literal = prefix.replace(/\\./gu, '')
  if ((literal.match(/\$/g)?.length ?? 0) % 2 || (literal.match(/\u0060/g)?.length ?? 0) % 2) return
  const from = pos - match[0].length
  const { inlineCode, link } = state.schema.marks
  if ((inlineCode && doc.rangeHasMark(from, pos, inlineCode)) || (link && doc.rangeHasMark(from, pos, link))) return
  return { from, to: pos, keyword: match[1] }
}

export function createNoteReferences(host: HTMLElement, enabled: () => boolean, options: NoteReferencesOptions = {}) {
  const doc = host.ownerDocument
  const win = doc.defaultView!
  const popupHost = options.popupContainer ?? host
  const ui = doc.createElement('div')
  const optionsId = 'study-reference-options-' + ++nextOptionsId
  ui.innerHTML = [
    '<section class="study-reference-popup" aria-label="选择文内引用" hidden>',
    '<label hidden>搜索笔记原文<input type="search" placeholder="输入关键词…" autocomplete="off"></label>',
    '<p class="study-reference-empty" hidden></p><div role="listbox" aria-label="引用候选">',
    '<div class="study-reference-results"></div>',
    '<button type="button" class="study-reference-select-text" role="option" tabindex="-1">从正文选择</button></div></section>',
    '<section class="study-reference-popup study-reference-pick" aria-label="选择引用原文" hidden>',
    '<p>选中要引用的文字</p><div class="study-reference-actions">',
    '<button type="button">取消</button><button type="button">引用这段</button></div></section>',
    '<section class="study-reference-popup study-reference-preview" role="dialog" aria-label="引用出处" hidden>',
    '<div class="study-reference-quote"></div><div class="study-reference-actions">',
    '<button type="button">关闭</button><button type="button">跳到原文</button></div></section>',
    '<button class="study-reference-return" type="button" hidden>返回引用处</button>',
  ].join('')
  const [menu, pick, preview, back] = Array.from(ui.children) as [HTMLElement, HTMLElement, HTMLElement, HTMLButtonElement]
  const input = menu.querySelector('input')!
  const list = menu.querySelector<HTMLElement>('[role="listbox"]')!
  const results = list.querySelector<HTMLElement>('.study-reference-results')!
  const pickOption = list.querySelector<HTMLButtonElement>('.study-reference-select-text')!
  const empty = menu.querySelector('p')!
  const [cancelPick, confirmPick] = Array.from(pick.querySelectorAll('button'))
  const [closePreview, jump] = Array.from(preview.querySelectorAll('button'))
  const quote = preview.querySelector<HTMLElement>('.study-reference-quote')!
  list.id = optionsId

  let session: Session | undefined
  let choices: ReferenceCandidate[] = []
  let externalChoices: ExternalReferenceCandidate[] = []
  let entries: ChoiceEntry[] = []
  let externalRequestId = 0
  let index = 0
  let owner: HTMLElement | undefined
  let dismissedAt: number | undefined
  let compositionStart: EditorState | undefined
  let reader: OpenLink | undefined
  let returnTo: HTMLAnchorElement | undefined
  let highlightTimer: number | undefined

  function place(popup: HTMLElement, anchor: { left: number; top: number; bottom: number }) {
    const { clientWidth, clientHeight } = doc.documentElement
    const { width, height } = popup.getBoundingClientRect()
    const left = Math.max(8, Math.min(anchor.left, clientWidth - width - 8))
    const below = anchor.bottom + 6
    const top = below + height <= clientHeight - 8 ? below : anchor.top - height - 6
    popup.style.left = left + 'px'
    popup.style.top = Math.max(8, Math.min(top, clientHeight - height - 8)) + 'px'
  }

  function placePopups(view: EditorView) {
    if (session?.mode === 'select') {
      const at = view.coordsAtPos(view.state.selection.head)
      const height = doc.documentElement.clientHeight
      const onScreen = at.top >= 0 && at.bottom <= height
      const anchor = !confirmPick.disabled && onScreen ? at : { left: 18, top: height - 14, bottom: height }
      place(pick, anchor)
    } else if (session) place(menu, view.coordsAtPos(session.insertion.to))
    if (reader) place(preview, reader.element.getBoundingClientRect())
  }

  function closeMenu() {
    session = undefined
    externalRequestId++
    externalChoices = []
    entries = []
    menu.hidden = pick.hidden = true
    if (owner?.getAttribute('aria-controls') === optionsId) {
      for (const name of ['aria-controls', 'aria-autocomplete', 'aria-activedescendant']) owner.removeAttribute(name)
    }
    owner = undefined
  }

  function closeReader() {
    reader = undefined
    preview.hidden = true
  }

  function clearHighlight(view: EditorView) {
    win.clearTimeout(highlightTimer)
    if (highlightKey.getState(view.state)?.find().length) view.dispatch(view.state.tr.setMeta(highlightKey, null))
  }

  function close(view: EditorView) {
    closeMenu()
    closeReader()
    returnTo = undefined
    back.hidden = true
    dismissedAt = undefined
    clearHighlight(view)
  }

  function selectOption(next: number, scroll: boolean) {
    const options = [...results.children, pickOption]
    index = (next + options.length) % options.length
    for (const [i, row] of options.entries()) row.setAttribute('aria-selected', String(i === index))
    const row = options[index]
    owner?.setAttribute('aria-activedescendant', row.id)
    if (scroll && row !== pickOption) {
      const rect = row.getBoundingClientRect()
      const bounds = results.getBoundingClientRect()
      if (rect.bottom > bounds.bottom) results.scrollTop += rect.bottom - bounds.bottom
      else if (rect.top < bounds.top) results.scrollTop -= bounds.top - rect.top
    }
  }

  function option(label: string, context: string, optionIndex: number) {
    const button = doc.createElement('button')
    button.type = 'button'
    button.tabIndex = -1
    button.id = optionsId + '-' + optionIndex
    button.dataset.optionIndex = String(optionIndex)
    button.setAttribute('role', 'option')
    const text = doc.createElement('span')
    text.textContent = label
    button.append(text)
    if (context) {
      const detail = doc.createElement('small')
      detail.textContent = context
      button.append(detail)
    }
    return button
  }

  function renderOptions(view: EditorView) {
    if (!session) return
    entries = [
      ...choices.map((candidate): ChoiceEntry => ({ kind: 'local', candidate })),
      ...externalChoices.map((candidate): ChoiceEntry => ({ kind: 'external', candidate })),
    ]
    results.replaceChildren(...entries.map((entry, i) => entry.kind === 'local'
      ? option(entry.candidate.text, entry.candidate.context, i)
      : option(entry.candidate.label, entry.candidate.preview, i)))
    results.scrollTop = 0
    pickOption.id = optionsId + '-' + entries.length
    pickOption.dataset.optionIndex = String(entries.length)
    empty.textContent = session.keyword.trim() ? '没有匹配的原句。' : '附近还没有候选。'
    empty.hidden = entries.length > 0
    menu.hidden = false
    input.parentElement!.hidden = session.mode !== 'search'
    owner = session.mode === 'typing' ? view.dom : input
    owner.setAttribute('aria-controls', optionsId)
    owner.setAttribute('aria-autocomplete', 'list')
    selectOption(0, false)
    placePopups(view)
  }

  function showChoices(view: EditorView) {
    if (!session) return
    const currentSession = session
    choices = referenceCandidates(session.doc, session.insertion, session.keyword)
    externalChoices = []
    renderOptions(view)
    if (options.externalReferences) {
      const requestId = ++externalRequestId
      void options.externalReferences(currentSession.keyword).then((list) => {
        if (requestId !== externalRequestId || session !== currentSession || view.isDestroyed) return
        externalChoices = [...list]
        renderOptions(view)
      }).catch(() => {
        // Keep local candidates if external lookup fails.
      })
    }
  }

  function openFromToolbar(view: EditorView) {
    if (!enabled() || !canPlaceReference(view.state.doc, view.state.selection.to)) return
    if (session?.mode === 'search') { cancel(view); return }
    closeMenu()
    closeReader()
    const { doc, selection } = view.state
    const { to } = selection
    if (!selection.empty) view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, to)))
    session = { mode: 'search', doc, insertion: { from: to, to }, keyword: '' }
    input.value = ''
    showChoices(view)
    input.focus({ preventScroll: true })
  }

  function cancel(view: EditorView) {
    const current = session
    if (current && current.insertion.from < current.insertion.to) dismissedAt = current.insertion.from
    closeMenu()
    if (current?.doc === view.state.doc && current.mode !== 'typing') {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(current.doc, current.insertion.to)).scrollIntoView())
    }
    view.focus()
  }

  function selectedSource(view: EditorView) {
    const current = session
    if (current?.doc !== view.state.doc) return
    const range = sourceRange(current.doc, view.state.selection)
    if (range && (range.to <= current.insertion.from || range.from >= current.insertion.to)) return range
  }

  function chooseSource(view: EditorView, range: ReferenceRange) {
    const current = session
    const { state } = view
    if (current?.doc !== state.doc) return
    const { from, to } = current.insertion
    const target = referenceId(state.doc, range)
    // Undo should restore the writing caret even after selecting the source elsewhere.
    closeMenu()
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, to)))
    const tr = closeHistory(view.state.tr)
    if (!target.existing) {
      const type = state.schema.nodes[referenceBoundary.node.id]
      tr.insert(range.to, type.create({ id: target.id, edge: 'end' }))
      tr.insert(range.from, type.create({ id: target.id, edge: 'start' }))
    }
    const at = tr.mapping.map(from, from === range.from ? -1 : 1)
    const until = from === to ? at : tr.mapping.map(to, -1)
    const link = state.schema.nodes[referenceLink.node.id].create({ id: target.id, label: referenceLabel(state.doc, range) })
    tr.replaceWith(at, until, link)
    tr.setSelection(TextSelection.create(tr.doc, at + link.nodeSize))
    view.dispatch(tr.scrollIntoView())
    view.dispatch(closeHistory(view.state.tr))
    view.focus()
  }

  function updateSelection(view: EditorView) {
    const range = selectedSource(view)
    confirmPick.disabled = !range
    pick.firstElementChild!.textContent = range ? '已选中引用原文' : '选中要引用的文字'
    placePopups(view)
  }

  function pickFromDocument(view: EditorView) {
    if (!session) return
    const current = session
    const nearby = current.keyword.trim() ? choices[0] : undefined
    closeMenu()
    session = { ...current, mode: 'select' }
    pick.hidden = false
    const start = nearby?.from ?? current.insertion.to
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start)).scrollIntoView())
    view.focus()
    updateSelection(view)
  }

  function chooseExternal(view: EditorView, candidate: ExternalReferenceCandidate) {
    const current = session
    const { state } = view
    if (current?.doc !== state.doc) return
    const { from, to } = current.insertion
    closeMenu()
    const tr = closeHistory(state.tr)
    tr.insertText(candidate.label, from, to)
    tr.setSelection(TextSelection.create(tr.doc, from + candidate.label.length))
    view.dispatch(tr.scrollIntoView())
    view.dispatch(closeHistory(view.state.tr))
    view.focus()
    options.onSelectExternalReference?.(candidate)
  }

  function chooseOption(view: EditorView, optionIndex: number) {
    const entry = entries[optionIndex]
    if (entry?.kind === 'local') chooseSource(view, entry.candidate)
    else if (entry?.kind === 'external') chooseExternal(view, entry.candidate)
    else pickFromDocument(view)
  }

  function handleKeys(view: EditorView, event: KeyboardEvent) {
    if (!session || event.isComposing || event.keyCode === 229 || view.composing) return false
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false
    if (event.key === 'Escape') cancel(view)
    else if (session.mode === 'select') {
      if (event.key !== 'Enter') return false
      const range = selectedSource(view)
      if (range) chooseSource(view, range)
    } else if (event.key === 'Enter') chooseOption(view, index)
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') selectOption(index + (event.key === 'ArrowDown' ? 1 : -1), true)
    else return false
    event.preventDefault()
    return true
  }

  function showReader(view: EditorView, element: HTMLAnchorElement) {
    closeMenu()
    const range = referenceSources(view.state.doc).get(element.dataset.referenceLink!)
    reader = { element, source: range }
    quote.replaceChildren()
    if (range) {
      const content = DOMSerializer.fromSchema(view.state.schema).serializeFragment(
        view.state.doc.slice(range.from, range.to).content, { document: doc },
      )
      content.querySelectorAll('[data-reference-edge]').forEach((node) => node.remove())
      content.querySelectorAll('a').forEach((node) => node.replaceWith(doc.createTextNode(node.textContent ?? '')))
      quote.append(content)
    } else quote.textContent = '找不到出处，原文可能已删除。'
    jump.hidden = !range
    preview.hidden = false
    placePopups(view)
    const first = range ? jump : closePreview
    first.focus({ preventScroll: true })
  }

  function syncTyping(view: EditorView, previous?: EditorState) {
    if (!enabled() || !view.hasFocus() || view.composing || (session && session.mode !== 'typing')) return
    const allowHash = !!options.externalReferences
    const query = queryAtCursor(view.state, allowHash)
    if (!query) {
      dismissedAt = undefined
      if (session) closeMenu()
      return
    }
    const { from, to, keyword } = query
    const continuing = session?.insertion.from === from
    if (continuing && session?.doc === view.state.doc && session.insertion.to === to) return
    const changed = previous?.doc.content.findDiffStart(view.state.doc.content)
    if (changed === from && previous && queryAtCursor(previous, allowHash)?.from !== from) dismissedAt = undefined
    if (!continuing && (from === dismissedAt || changed == null || changed < from || changed >= to)) {
      if (session) closeMenu()
      return
    }
    closeReader()
    session = { mode: 'typing', doc: view.state.doc, insertion: { from, to }, keyword }
    showChoices(view)
  }

  const plugin = $prose(() => new Plugin<DecorationSet>({
    key: highlightKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, previous) {
        const next: ReferenceRange | null | undefined = tr.getMeta(highlightKey)
        if (next === undefined) return previous.map(tr.mapping, tr.doc)
        if (next === null) return DecorationSet.empty
        return DecorationSet.create(tr.doc, [Decoration.inline(next.from, next.to, { class: 'study-reference-highlight' })])
      },
    },
    props: {
      decorations: (state) => highlightKey.getState(state),
      transformPasted: (slice, view) => removeCopiedAnchors(slice, view.state.doc),
      handleDOMEvents: {
        keydown: handleKeys,
        compositionstart(view) {
          compositionStart = view.state
          if (session?.mode === 'typing') closeMenu()
          return false
        },
        compositionend(view) {
          const previous = compositionStart
          compositionStart = undefined
          queueMicrotask(() => { if (!view.isDestroyed) syncTyping(view, previous) })
          return false
        },
        click(view, event) {
          const element = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[data-reference-link]')
          if (!element || !enabled()) return false
          event.preventDefault()
          if (session?.mode !== 'select') showReader(view, element)
          return true
        },
      },
    },
    view(view) {
      const controller = new AbortController()
      const options = { signal: controller.signal }
      popupHost.append(ui)
      input.addEventListener('input', () => {
        if (session?.mode !== 'search') return
        session.keyword = input.value
        showChoices(view)
      }, options)
      menu.addEventListener('pointerdown', (event) => {
        if (event.target instanceof Element && event.target.closest('button')) event.preventDefault()
      }, options)
      menu.addEventListener('click', (event) => {
        const row = event.target instanceof Element && event.target.closest<HTMLButtonElement>('[data-option-index]')
        if (session && row) chooseOption(view, Number(row.dataset.optionIndex))
      }, options)
      menu.addEventListener('keydown', (event) => handleKeys(view, event), options)
      pick.addEventListener('pointerdown', (event) => event.preventDefault(), options)
      pick.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') handleKeys(view, event)
      }, options)
      cancelPick.addEventListener('click', () => cancel(view), options)
      confirmPick.addEventListener('click', () => {
        const range = selectedSource(view)
        if (range) chooseSource(view, range)
      }, options)
      function dismissPreview() {
        const origin = reader?.element
        closeReader()
        origin?.focus({ preventScroll: true })
      }
      closePreview.addEventListener('click', dismissPreview, options)
      preview.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { event.preventDefault(); dismissPreview() }
      }, options)
      jump.addEventListener('click', () => {
        if (!reader?.source) return
        const range = reader.source
        returnTo = reader.element
        closeReader()
        clearHighlight(view)
        view.dispatch(view.state.tr.setMeta(highlightKey, range))
        const target = view.domAtPos(range.from).node
        const element = view.dom.querySelector('.study-reference-highlight')
          ?? (target instanceof Element ? target : target.parentElement)
        element?.scrollIntoView({ block: 'center', behavior: 'instant' })
        back.hidden = false
        back.focus({ preventScroll: true })
        highlightTimer = win.setTimeout(() => clearHighlight(view), 3000)
      }, options)
      back.addEventListener('click', () => {
        const origin = returnTo
        returnTo = undefined
        back.hidden = true
        clearHighlight(view)
        origin?.scrollIntoView({ block: 'center', behavior: 'instant' })
        origin?.focus({ preventScroll: true })
      }, options)
      doc.addEventListener('pointerdown', (event) => {
        if (!(event.target instanceof Node) || ui.contains(event.target)) return
        if (session?.mode !== 'select') closeMenu()
        closeReader()
      }, { ...options, capture: true })
      doc.addEventListener('focusin', (event) => {
        const target = event.target
        if (!(target instanceof Node) || ui.contains(target) || host.contains(target)) return
        if (session?.mode !== 'select') closeMenu()
        closeReader()
      }, options)
      win.addEventListener('resize', () => placePopups(view), options)
      win.addEventListener('scroll', () => placePopups(view), { ...options, capture: true, passive: true })
      return {
        update(view, previous) {
          if (view.state.doc !== previous.doc) {
            closeReader()
            returnTo = undefined
            back.hidden = true
            if (session && session.mode !== 'typing') closeMenu()
          }
          if (session?.mode === 'select') updateSelection(view)
          else syncTyping(view, previous)
        },
        destroy() {
          controller.abort()
          win.clearTimeout(highlightTimer)
          closeMenu()
          ui.remove()
        },
      }
    },
  }))

  function contains(target: EventTarget | null): boolean {
    return target instanceof Node && ui.contains(target)
  }

  return { plugin, close, openFromToolbar, active: () => !!session || !!reader, contains }
}
