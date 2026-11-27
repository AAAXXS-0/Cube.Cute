import { Fragment, Slice, type Node } from '@milkdown/kit/prose/model'
import { $nodeSchema, $remark } from '@milkdown/kit/utils'

export interface ReferenceRange { from: number; to: number }
export interface ReferenceCandidate extends ReferenceRange { text: string; context: string }

const idPattern = /^study-ref-[a-f0-9]{24}$/
const startPattern = /^<wbr id="(study-ref-[a-f0-9]{24})"\s*\/?>$/
const endPattern = /^<!--\s*study-ref-end:(study-ref-[a-f0-9]{24})\s*-->$/
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })
const characters = new Intl.Segmenter()
const labelLength = 6

const boundaryName = 'study_reference_boundary'
const linkName = 'study_reference_link'

type Edge = 'start' | 'end'
interface MarkdownNode {
  type: string
  children?: MarkdownNode[]
  value?: unknown
  url?: unknown
  title?: unknown
  referenceId?: string
  edge?: Edge
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && idPattern.test(value)
}

// Recognize only the markers written by our serializer. Leave other HTML as ordinary Markdown HTML.
export const referenceMarkdown = $remark('studyNoteReference', () => () => (tree) => {
  function read(node: MarkdownNode) {
    if (node.type === 'html' && typeof node.value === 'string') {
      const start = node.value.match(startPattern)
      const end = node.value.match(endPattern)
      if (start || end) {
        node.type = boundaryName
        node.referenceId = (start ?? end)![1]
        node.edge = start ? 'start' : 'end'
      }
    } else if (node.type === 'link' && typeof node.url === 'string' && node.url.startsWith('#')
      && validId(node.url.slice(1)) && !node.title && node.children?.length === 1 && node.children[0].type === 'text') {
      node.type = linkName
      node.referenceId = node.url.slice(1)
      node.value = node.children[0].value
    }
    node.children?.forEach(read)
  }
  read(tree)
})

export const referenceBoundary = $nodeSchema(boundaryName, () => ({
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  attrs: { id: {}, edge: {} },
  toDOM: (node) => ['span', {
    'data-reference-id': node.attrs.id, 'data-reference-edge': node.attrs.edge,
    'aria-hidden': 'true', contenteditable: 'false',
  }],
  parseDOM: [{
    tag: 'span[data-reference-id][data-reference-edge]',
    getAttrs(dom) {
      if (!(dom instanceof HTMLElement)) return false
      const { referenceId: id, referenceEdge: edge } = dom.dataset
      return validId(id) && (edge === 'start' || edge === 'end') ? { id, edge } : false
    },
  }],
  parseMarkdown: {
    match: (node) => node.type === boundaryName,
    runner: (state, node, type) => { state.addNode(type, { id: node.referenceId, edge: node.edge }) },
  },
  toMarkdown: {
    match: (node) => node.type.name === boundaryName,
    runner: (state, { attrs }) => {
      state.addNode('html', undefined, attrs.edge === 'start' ? '<wbr id="' + attrs.id + '">' : '<!-- study-ref-end:' + attrs.id + ' -->')
    },
  },
}))

export const referenceLink = $nodeSchema(linkName, () => ({
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  attrs: { id: {}, label: { default: '@引用' } },
  toDOM: ({ attrs }) => ['a', {
    class: 'study-reference-link',
    'data-reference-link': attrs.id, href: '#' + attrs.id, contenteditable: 'false',
  }, attrs.label],
  parseDOM: [{
    tag: 'a[data-reference-link]',
    getAttrs(dom) {
      if (!(dom instanceof HTMLElement) || !validId(dom.dataset.referenceLink)) return false
      return { id: dom.dataset.referenceLink, label: dom.textContent || '@引用' }
    },
  }],
  parseMarkdown: {
    match: (node) => node.type === linkName,
    runner: (state, node, type) => { state.addNode(type, { id: node.referenceId, label: node.value }) },
  },
  toMarkdown: {
    match: (node) => node.type.name === linkName,
    runner: (state, { attrs }) => {
      state.openNode('link', undefined, { url: '#' + attrs.id }).addNode('text', undefined, attrs.label).closeNode()
    },
  },
}))

export function isReferenceNode(node: Node) {
  return node.type.name === boundaryName || node.type.name === linkName
}

export function canPlaceReference(doc: Node, pos: number) {
  const { parent } = doc.resolve(pos)
  return parent.inlineContent && !parent.type.spec.code
}

// Keep one character per inline atom while finding positions in the document.
function searchLeaf(node: Node) {
  if (isReferenceNode(node)) return ' '
  if (node.type.name === 'hardbreak') return '\n'
  return '\uFFFC'
}

export function sourceRange(doc: Node, { from, to }: ReferenceRange): ReferenceRange | undefined {
  if (from >= to) return
  const start = doc.resolve(from)
  if (!start.sameParent(doc.resolve(to)) || !canPlaceReference(doc, from)) return
  const raw = doc.textBetween(from, to, '', searchLeaf)
  const text = raw.trim()
  if (!text) return
  const first = from + raw.indexOf(text)
  return { from: first, to: first + text.length }
}

function excerpt(doc: Node, { from, to }: ReferenceRange, mathLabel?: string) {
  return doc.textBetween(from, to, '', (child) => {
    if (child.type.name === 'math_inline') return mathLabel ?? '$' + child.attrs.value + '$'
    if (child.type.name === 'image') return child.attrs.alt || '图片'
    return isReferenceNode(child) ? '' : ' '
  }).replace(/\s+/g, ' ').trim()
}

export function referenceLabel(doc: Node, range: ReferenceRange) {
  const text = excerpt(doc, range, '公式')
  const letters = Array.from(characters.segment(text), ({ segment }) => segment)
  if (!letters.length) return '@引用'
  const prefix = letters.slice(0, labelLength).join('').trimEnd()
  return '@' + prefix + (letters.length > labelLength ? '...' : '')
}

const referenceLimit = 12

export function referenceCandidates(doc: Node, insertion: ReferenceRange, keyword: string): ReferenceCandidate[] {
  const words = keyword.normalize('NFKC').toLowerCase().trim().split(/\s+/u).filter(Boolean)
  const choices: ReferenceCandidate[] = []
  let section = ''
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return
    if (block.type.spec.code) return false
    const offset = pos + 1
    const blockEnd = offset + block.content.size
    if (block.type.name === 'heading') section = excerpt(doc, { from: offset, to: blockEnd })
    if (!words.length && offset > insertion.from) return false
    const raw = block.textBetween(0, block.content.size, '', searchLeaf)
    const writingInBlock = offset <= insertion.from && insertion.from <= blockEnd
    const ranges = Array.from(sentences.segment(raw))
    for (const { index, segment } of ranges) {
      const start = offset + index
      const range = sourceRange(doc, { from: start, to: start + segment.length })
      if (!range || (range.from < insertion.to && range.to > insertion.from)) continue
      if (!words.length) {
        if (range.to > insertion.from) continue
        // With no keyword, skip the sentence we are currently writing the reference after.
        if (writingInBlock && !raw.slice(range.to - offset, insertion.from - offset).trim()) continue
      }
      const text = excerpt(doc, range)
      const searchable = text.normalize('NFKC').toLowerCase()
      if (!text || !words.every((word) => searchable.includes(word))) continue
      const neighbors = excerpt(doc, { from: Math.max(offset, range.from - 32), to: Math.min(blockEnd, range.to + 32) })
      choices.push({ ...range, text, context: section && section !== text ? section : neighbors === text ? '' : neighbors })
    }
    return false
  })
  const distance = (range: ReferenceRange) => range.to <= insertion.from ? insertion.from - range.to : range.from - insertion.to
  return choices.sort((a, b) => distance(a) - distance(b)).slice(0, referenceLimit)
}

interface ReferenceEdges { start?: number; end?: number; repeated?: boolean }

function referenceEdges(doc: Node) {
  const edges = new Map<string, ReferenceEdges>()
  doc.descendants((node, pos) => {
    if (node.type.name !== boundaryName) return
    const { id, edge } = node.attrs as { id: string; edge: Edge }
    const pair = edges.get(id) ?? {}
    if (pair[edge] !== undefined) pair.repeated = true
    pair[edge] = edge === 'start' ? pos + node.nodeSize : pos
    edges.set(id, pair)
  })
  return edges
}

export function referenceSources(doc: Node) {
  const sources = new Map<string, ReferenceRange>()
  for (const [id, { start, end, repeated }] of referenceEdges(doc)) {
    if (start === undefined || end === undefined || repeated) continue
    const range = sourceRange(doc, { from: start, to: end })
    if (range) sources.set(id, range)
  }
  return sources
}

export function referenceId(doc: Node, range: ReferenceRange) {
  for (const [id, source] of referenceSources(doc)) {
    if (range.from === source.from && range.to === source.to) return { id, existing: true }
  }
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return { id: 'study-ref-' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''), existing: false }
}

export function removeCopiedAnchors(slice: Slice, doc: Node) {
  const copied = new Set<string>()
  slice.content.descendants((node) => {
    if (node.type.name === boundaryName) copied.add(node.attrs.id)
  })
  if (!copied.size) return slice
  const edges = referenceEdges(doc)
  const collisions = new Set(Array.from(copied).filter((id) => edges.has(id)))
  if (!collisions.size) return slice

  function filter(fragment: Fragment): Fragment {
    const children: Node[] = []
    fragment.forEach((node) => {
      if (node.type.name === boundaryName && collisions.has(node.attrs.id)) return
      children.push(node.childCount ? node.copy(filter(node.content)) : node)
    })
    return Fragment.fromArray(children)
  }

  const content = filter(slice.content)
  const open = Slice.maxOpen(content)
  return new Slice(content, Math.min(slice.openStart, open.openStart), Math.min(slice.openEnd, open.openEnd))
}

export function preservesReferences(before: Node, after: Node) {
  function sequence(doc: Node) {
    const entries: string[] = []
    doc.descendants((node) => {
      if (isReferenceNode(node)) entries.push([node.type.name, node.attrs.id, node.attrs.edge ?? node.attrs.label].join(':'))
    })
    return entries.join('\n')
  }
  if (sequence(before) !== sequence(after)) return false
  const sources = referenceSources(after)
  for (const [id, range] of referenceSources(before)) {
    const next = sources.get(id)
    if (!next || excerpt(before, range) !== excerpt(after, next)) return false
  }
  return true
}
