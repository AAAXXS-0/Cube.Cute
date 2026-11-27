import type { CodeBlockConfig } from '@milkdown/kit/component/code-block'
import { DOMSerializer, type Node } from '@milkdown/kit/prose/model'
import diff from 'fast-diff'
import { showFormatDiff } from './format-review.ts'
import { mermaidFoldStates } from './mermaid-fold.ts'
import { isMermaidBlock } from './mermaid.ts'

type Side = 'before' | 'after'
type PreviewMode = Side | 'source'
type RenderCode = CodeBlockConfig['renderPreview']
interface BlockRange { from: number; to: number }
type FormatChange = Record<Side, BlockRange>

interface PreviewSnapshot {
  before: Node
  after: Node
  originalMarkdown: string
  formattedMarkdown: string
  mermaidFolds: readonly string[]
  renderCode?: RenderCode
}

function blockChanges(before: Node, after: Node): FormatChange[] {
  const keys = new Map<string, string>()
  function encode(doc: Node) {
    let blocks = ''
    doc.forEach((block) => {
      const signature = JSON.stringify(block.toJSON(), (_name, value) => {
        if (value?.type !== 'heading') return value
        // Crepe fills in heading IDs in the editor after the Markdown has been parsed.
        const { id: _, ...attrs } = value.attrs
        return { ...value, attrs }
      })
      let key = keys.get(signature)
      if (!key) {
        // A single UTF-16 character represents each distinct Markdown block.
        key = String.fromCharCode(keys.size + 1)
        keys.set(signature, key)
      }
      blocks += key
    })
    return blocks
  }
  const left = encode(before)
  const right = encode(after)
  if (keys.size >= 0xd800) return [{ before: { from: 0, to: before.childCount }, after: { from: 0, to: after.childCount } }]

  const changes: FormatChange[] = []
  let oldIndex = 0
  let newIndex = 0
  let change: FormatChange | undefined
  for (const [operation, blocks] of diff(left, right)) {
    if (operation === diff.EQUAL) {
      oldIndex += blocks.length
      newIndex += blocks.length
      change = undefined
      continue
    }
    if (!change) {
      change = { before: { from: oldIndex, to: oldIndex }, after: { from: newIndex, to: newIndex } }
      changes.push(change)
    }
    if (operation === diff.DELETE) change.before.to = oldIndex += blocks.length
    else change.after.to = newIndex += blocks.length
  }
  return changes
}

function previewSerializer(doc: Node, owner: Document, keys: readonly string[], renderCode?: RenderCode) {
  const standard = DOMSerializer.fromSchema(doc.type.schema)
  const diagrams = mermaidFoldStates(doc, keys)
  let diagram = 0
  function show(target: HTMLElement, result: string | HTMLElement) {
    if (typeof result === 'string') target.innerHTML = result
    else target.replaceChildren(result)
  }
  return new DOMSerializer({
    ...standard.nodes,
    code_block(node) {
      const language = String(node.attrs.language)
      const code = node.textContent
      if (isMermaidBlock(node)) {
        const details = owner.createElement('details')
        const summary = owner.createElement('summary')
        summary.textContent = 'Mermaid 流程图'
        const content = owner.createElement('div')
        details.className = 'study-preview-diagram'
        details.open = !diagrams[diagram++]?.folded
        details.append(summary, content)
        let rendered = false
        function draw() {
          if (!details.open || rendered) return
          rendered = true
          const preview = renderCode?.(language, code, (value) => { if (value && details.isConnected) show(content, value) })
          if (preview) show(content, preview)
          else {
            const fallback = owner.createElement('pre')
            fallback.textContent = code
            content.append(fallback)
          }
        }
        draw()
        details.addEventListener('toggle', draw)
        return details
      }
      if (language.toLowerCase() === 'latex') {
        const preview = renderCode?.(language, code, () => {})
        if (preview) {
          const equation = owner.createElement('div')
          equation.className = 'study-preview-equation'
          show(equation, preview)
          return equation
        }
      }
      return standard.nodes.code_block(node)
    },
  }, standard.marks)
}

function renderDocument(target: HTMLElement, doc: Node, changes: FormatChange[], side: Side, snapshot: PreviewSnapshot) {
  const owner = target.ownerDocument
  const serializer = previewSerializer(doc, owner, snapshot.mermaidFolds, snapshot.renderCode)
  const fragment = owner.createDocumentFragment()
  function appendBlocks(parent: DocumentFragment | HTMLElement, from: number, to: number) {
    for (let i = from; i < to; i++) parent.append(serializer.serializeNode(doc.child(i), { document: owner }))
  }
  let offset = 0
  for (const [index, change] of changes.entries()) {
    const { from, to } = change[side]
    appendBlocks(fragment, offset, from)
    const section = owner.createElement('div')
    section.className = 'study-preview-change'
    section.dataset.previewChange = String(index)
    if (from < to) appendBlocks(section, from, to)
    else {
      section.classList.add('study-preview-boundary')
      section.textContent = side === 'before' ? '此处新增内容' : '此处删除内容'
    }
    fragment.append(section)
    offset = to
  }
  appendBlocks(fragment, offset, doc.childCount)
  for (const link of fragment.querySelectorAll('a[href^="#"]')) {
    const label = owner.createElement('span')
    if (link.hasAttribute('data-reference-link')) label.className = 'study-reference-link'
    label.replaceChildren(...link.childNodes)
    link.replaceWith(label)
  }
  fragment.querySelectorAll(':is(h1, h2, h3, h4, h5, h6)[id]').forEach((heading) => heading.removeAttribute('id'))
  fragment.querySelectorAll('input').forEach((input) => { input.disabled = true })
  target.replaceChildren(fragment)
}

export function createFormatPreview(pane: HTMLElement, options: AddEventListenerOptions) {
  const before = pane.querySelector<HTMLElement>('[data-preview-content="before"]')!
  const after = pane.querySelector<HTMLElement>('[data-preview-content="after"]')!
  const source = pane.querySelector<HTMLElement>('[data-preview-content="source"]')!
  const views = { before, after, source }
  const modeButtons = Array.from(pane.querySelectorAll<HTMLButtonElement>('[data-preview-mode]'))
  const navigation = pane.querySelector<HTMLElement>('[data-preview-navigation]')!
  const position = pane.querySelector<HTMLElement>('[data-preview-position]')!
  const previous = pane.querySelector<HTMLButtonElement>('[data-preview-previous]')!
  const next = pane.querySelector<HTMLButtonElement>('[data-preview-next]')!
  const sameLayout = pane.querySelector<HTMLElement>('[data-preview-same-layout]')!
  const rendered = new Set<PreviewMode>()
  let snapshot: PreviewSnapshot | undefined
  let changes: FormatChange[] = []
  let mode: PreviewMode = 'after'
  let current = 0

  function focusChange() {
    const active = views[mode].querySelector<HTMLElement>('[data-preview-change="' + current + '"]')
    const last = views[mode].querySelector('[data-preview-current]')
    last?.removeAttribute('data-preview-current')
    active?.setAttribute('data-preview-current', '')
    active?.scrollIntoView({ block: 'center', behavior: 'instant' })
    position.textContent = (current + 1) + ' / ' + changes.length
    previous.disabled = current === 0
    next.disabled = current + 1 === changes.length
  }

  function select(nextMode: PreviewMode) {
    if (!snapshot) return
    mode = nextMode
    for (const [key, content] of Object.entries(views)) content.hidden = key !== mode
    for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.previewMode === mode))
    navigation.hidden = mode === 'source' || changes.length === 0
    sameLayout.hidden = mode === 'source' || changes.length > 0
    if (!rendered.has(mode)) {
      if (mode === 'source') showFormatDiff(source, snapshot.originalMarkdown, snapshot.formattedMarkdown)
      else renderDocument(views[mode], snapshot[mode], changes, mode, snapshot)
      rendered.add(mode)
    }
    if (mode !== 'source' && changes.length) focusChange()
  }

  function close() {
    pane.hidden = true
    snapshot = undefined
    changes = []
    rendered.clear()
    for (const content of Object.values(views)) content.replaceChildren()
  }

  function open(value: PreviewSnapshot) {
    pane.hidden = false
    snapshot = value
    changes = blockChanges(value.before, value.after)
    current = 0
    select('after')
    modeButtons.find((button) => button.dataset.previewMode === 'after')?.focus({ preventScroll: true })
  }

  for (const button of modeButtons) button.addEventListener('click', () => select(button.dataset.previewMode as PreviewMode), options)
  previous.addEventListener('click', () => { if (current > 0) { current--; focusChange() } }, options)
  next.addEventListener('click', () => { if (current + 1 < changes.length) { current++; focusChange() } }, options)
  return { open, close }
}
