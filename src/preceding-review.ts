import { DOMSerializer, Mark, type Node, type Schema } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey, type EditorState } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { isMermaidBlock } from './mermaid.ts'
import { isReferenceNode } from './note-reference-model.ts'
import type { ReviewRange } from './review-types.ts'

export interface ReviewedText extends ReviewRange {
  text: string
}

interface SuggestionTarget extends ReviewRange {
  text: string
  cue?: string
  context: string
  source?: 'model'
}

export type FormulaSuggestion = SuggestionTarget & { kind: 'formula' | 'latex' | 'equation'; latex: string }
export type PrecedingSuggestion = FormulaSuggestion
  | (SuggestionTarget & { kind: 'emphasis' })
  | (SuggestionTarget & { kind: 'diagram'; anchor: string; code: string; svg: string })

interface ReviewState {
  ignored: PrecedingSuggestion[]
  model: PrecedingSuggestion[]
  reviewed: ReviewedText[]
}

export type PrecedingReviewUpdate =
  | { type: 'ignore'; item: PrecedingSuggestion }
  | { type: 'model'; reviewed: ReviewedText[]; items: PrecedingSuggestion[] }
  | { type: 'clear-model' }

export const precedingReviewKey = new PluginKey<ReviewState>('study-preceding-review')

const fractionPattern = /(?<![\w./／\\^$+−-])([+−-]?)([a-z]|\d{1,8})[ \t]*[/／][ \t]*([a-z]|\d{1,8})(?![\w/／\\^$⁰¹²³⁴⁵⁶⁷⁸⁹]|\.[\w.]|[ \t]*[/／^])/giu
const mathCue = /导数|求导|微分|积分|函数|分式|分数|分母|分子|倒数|极限|方程|约分|\b(?:derivative|integral|fraction|denominator|numerator|limit)\b/iu
const clauseBreak = /[。！？；!?;\n\uFFFC]/u
const repeatedCommandPrefix = /\\{2,}(?=(?:int|iint|iiint|oint|frac|dfrac|tfrac|sqrt|sum|prod|lim|ln|log)\b)/gu
const multilineMath = /\\(?:begin|substack)\b/u
const scanned = new WeakMap<Node, PrecedingSuggestion[]>()
const inlineRepairs = new WeakMap<Node, string | null>()

export function canRenderInlineLatex(schema: Schema, latex: string): boolean {
  const node = schema.nodes.math_inline.create({ value: latex })
  const preview = DOMSerializer.fromSchema(schema).serializeNode(node)
  return preview instanceof HTMLElement && !preview.querySelector('.katex-error')
}

function repairInlineLatex(node: Node): string | null {
  const cached = inlineRepairs.get(node)
  if (cached !== undefined) return cached
  const original: string = node.attrs.value
  let repair: string | null = null
  if (!multilineMath.test(original)) {
    const latex = original.replace(repeatedCommandPrefix, '\\')
    if (latex !== original && canRenderInlineLatex(node.type.schema, latex)) repair = latex
  }
  inlineRepairs.set(node, repair)
  return repair
}

function scanParagraph(paragraph: Node): PrecedingSuggestion[] {
  const cached = scanned.get(paragraph)
  if (cached) return cached

  const content = paragraph.textBetween(0, paragraph.content.size, '', '\uFFFC')
  const suggestions: PrecedingSuggestion[] = []
  for (const match of content.matchAll(fractionPattern)) {
    const [text, sign, numerator, denominator] = match
    const from = match.index
    const to = from + text.length
    const { node, offset } = paragraph.childAfter(from)
    if (!node?.isText || to > offset + node.nodeSize || node.marks.some((mark) => mark.type.spec.code || mark.type.name === 'link')) continue

    const before = content.slice(Math.max(0, from - 36), from).split(clauseBreak).at(-1) ?? ''
    const after = content.slice(to, to + 36).split(clauseBreak)[0]
    if (/[/／^]\s*$/u.test(before)) continue
    const cue = (after.match(mathCue) ?? before.match(mathCue))?.[0]
    if (!cue) continue

    const latex = `${sign === '−' ? '-' : sign}\\frac{${numerator}}{${denominator}}`
    suggestions.push({ kind: 'formula', from, to, text, latex, cue, context: `${before.slice(-12)}${text}${after.slice(0, 18)}`.trim() })
  }
  paragraph.forEach((node, from) => {
    if (node.type.name !== 'math_inline') return
    const latex = repairInlineLatex(node)
    if (latex === null) return
    const to = from + node.nodeSize
    const before = content.slice(Math.max(0, from - 14), from).split(clauseBreak).at(-1) ?? ''
    const after = content.slice(to, to + 16).split(clauseBreak)[0]
    suggestions.push({ kind: 'latex', from, to, text: node.attrs.value, latex, context: `${before}…${after}`.trim() })
  })
  suggestions.sort((a, b) => a.from - b.from)
  scanned.set(paragraph, suggestions)
  return suggestions
}

export function samePrecedingTarget(a: PrecedingSuggestion, b: PrecedingSuggestion): boolean {
  return a.kind === b.kind && a.from === b.from && a.to === b.to
    && (a.kind === 'diagram' && b.kind === 'diagram' ? a.anchor === b.anchor : a.text === b.text)
    && (!a.cue || !b.cue || a.cue === b.cue)
}

export function samePrecedingSuggestion(a: PrecedingSuggestion, b: PrecedingSuggestion): boolean {
  if (!samePrecedingTarget(a, b)) return false
  if ('latex' in a) return 'latex' in b && a.latex === b.latex
  if (a.kind === 'diagram') return b.kind === 'diagram' && a.code === b.code
  return true
}

export function reviewLeafText(node: Node): string {
  if (isReferenceNode(node)) return ''
  return node.type.name === 'math_inline' ? `$${node.attrs.value}$` : '\uFFFC'
}

export function canInsertReviewDiagram(doc: Node, to: number): boolean {
  const end = doc.resolve(to)
  if (isMermaidBlock(end.nodeAfter)) return false
  const index = end.index()
  return end.parent.canReplaceWith(index, index, doc.type.schema.nodes.code_block)
}

export function matchesPrecedingSource(doc: Node, item: PrecedingSuggestion): boolean {
  if (item.kind === 'diagram') {
    const paragraph = doc.nodeAt(item.from)
    return paragraph?.type.name === 'paragraph' && paragraph.nodeSize === item.to - item.from
      && paragraph.textBetween(0, paragraph.content.size, '', reviewLeafText) === item.anchor
      && canInsertReviewDiagram(doc, item.to)
  }
  if (item.kind === 'latex') {
    const node = doc.nodeAt(item.from)
    return node?.type.name === 'math_inline' && node.nodeSize === item.to - item.from && node.attrs.value === item.text
  }
  const from = doc.resolve(item.from)
  const to = doc.resolve(item.to)
  const equation = item.kind === 'equation'
  if (!from.sameParent(to) || from.parent.type.name !== 'paragraph'
    || doc.textBetween(item.from, item.to, '', equation ? reviewLeafText : '\uFFFC') !== item.text) return false
  if (item.kind === 'emphasis' && doc.rangeHasMark(item.from, item.to, doc.type.schema.marks.strong)) return false
  const originalMarks = from.nodeAfter?.marks ?? []
  let valid = true
  let hasMath = false
  from.parent.nodesBetween(from.parentOffset, to.parentOffset, (node) => {
    const math = node.type.name === 'math_inline'
    if (math) hasMath = true
    if ((!node.isText && !(math && equation)) || node.marks.some((mark) => mark.type.spec.code || mark.type.name === 'link')
      || (equation && !Mark.sameSet(originalMarks, node.marks))) valid = false
  })
  return valid && (!equation || hasMath)
}

export interface ReviewParagraph {
  node: Node
  pos: number
  through: number
}

export function recentReviewParagraphs(state: EditorState): ReviewParagraph[] {
  const { $from } = state.selection
  if (!$from.depth || $from.parent.type.name !== 'paragraph') return []

  const paragraphs: ReviewParagraph[] = []
  const parentDepth = $from.depth - 1
  const parent = $from.node(parentDepth)
  const cursorBlock = $from.before()
  let pos = cursorBlock
  for (let index = $from.index(parentDepth) - 1; index >= 0; index--) {
    const previous = parent.child(index)
    pos -= previous.nodeSize
    if (isMermaidBlock(previous)) continue
    if (previous.type.name === 'paragraph') paragraphs.push({ node: previous, pos, through: previous.content.size })
    break
  }
  paragraphs.push({ node: $from.parent, pos: cursorBlock, through: $from.parentOffset })
  return paragraphs
}

export function precedingSuggestions(state: EditorState, includeLocal = true): PrecedingSuggestion[] {
  const paragraphs = recentReviewParagraphs(state)
  const { ignored = [], model = [] } = precedingReviewKey.getState(state) ?? {}
  const suggestions = model.filter((item) => paragraphs.some(({ node, pos, through }) => item.kind === 'diagram'
    ? item.from === pos && item.to === pos + node.nodeSize && through === node.content.size
    : item.from > pos && item.to <= pos + 1 + through))
  if (includeLocal) {
    for (const { node, pos, through } of paragraphs) {
      for (const original of scanParagraph(node)) {
        if (original.to > through) continue
        const item = { ...original, from: pos + 1 + original.from, to: pos + 1 + original.to }
        if (!suggestions.some((current) => samePrecedingTarget(current, item))) suggestions.push(item)
      }
    }
  }
  return suggestions.filter((item) => !ignored.some((old) => samePrecedingTarget(item, old)))
    .sort((a, b) => a.from - b.from)
}

export function precedingReview(onChange: (state: EditorState) => void, onEdit: (view: EditorView) => void) {
  return $prose(() => new Plugin<ReviewState>({
    key: precedingReviewKey,
    state: {
      init: () => ({ ignored: [], model: [], reviewed: [] }),
      apply(tr, current) {
        const update: PrecedingReviewUpdate | undefined = tr.getMeta(precedingReviewKey)
        if (!tr.docChanged && !update) return current
        function mapRange<T extends ReviewRange>(item: T): T | undefined {
          const from = tr.mapping.mapResult(item.from, 1)
          const to = tr.mapping.mapResult(item.to, -1)
          if (from.deleted || to.deleted || from.pos >= to.pos) return
          return from.pos === item.from && to.pos === item.to ? item : { ...item, from: from.pos, to: to.pos }
        }
        function mapSuggestion(item: PrecedingSuggestion): PrecedingSuggestion[] {
          const mapped = mapRange(item)
          return mapped && matchesPrecedingSource(tr.doc, mapped) ? [mapped] : []
        }
        let { ignored, model, reviewed } = current
        if (tr.docChanged) {
          ignored = ignored.flatMap(mapSuggestion)
          model = model.flatMap(mapSuggestion)
          reviewed = reviewed.flatMap((item) => mapRange(item) ?? [])
        }
        if (update?.type === 'ignore') ignored = [...ignored, update.item]
        if (update?.type === 'clear-model') {
          model = []
          reviewed = []
        }
        if (update?.type === 'model') {
          model = model.filter((item) => !update.reviewed.some(({ from, to }) => item.from >= from && item.to <= to)
            && !update.items.some((fresh) => samePrecedingTarget(item, fresh)))
          model = [...model, ...update.items]
          reviewed = reviewed.filter((item) => !update.reviewed.some(({ from, to }) => item.from < to && item.to > from))
          reviewed.push(...update.reviewed)
        }
        return { ignored, model, reviewed }
      },
    },
    view(view) {
      onChange(view.state)
      return {
        update(view, previous) {
          const { state } = view
          if (state.doc !== previous.doc) onEdit(view)
          if (state.doc !== previous.doc || !state.selection.eq(previous.selection)
            || precedingReviewKey.getState(state) !== precedingReviewKey.getState(previous)) onChange(state)
        },
      }
    },
  }))
}
