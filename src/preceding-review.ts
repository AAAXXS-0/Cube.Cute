import { DOMSerializer, type Node } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey, type EditorState } from '@milkdown/kit/prose/state'
import { $prose } from '@milkdown/kit/utils'

export interface PrecedingSuggestion {
  kind: 'fraction' | 'latex'
  from: number
  to: number
  text: string
  latex: string
  cue?: string
  context: string
}

export const precedingReviewKey = new PluginKey<PrecedingSuggestion[]>('study-preceding-review')

const fractionPattern = /(?<![\w./／\\^$+−-])([+−-]?)([a-z]|\d{1,8})[ \t]*[/／][ \t]*([a-z]|\d{1,8})(?![\w/／\\^$⁰¹²³⁴⁵⁶⁷⁸⁹]|\.[\w.]|[ \t]*[/／^])/giu
const mathCue = /导数|求导|微分|积分|函数|分式|分数|分母|分子|倒数|极限|方程|约分|\b(?:derivative|integral|fraction|denominator|numerator|limit)\b/iu
const clauseBreak = /[。！？；!?;\n\uFFFC]/u
const repeatedCommandPrefix = /\\{2,}(?=(?:int|iint|iiint|oint|frac|dfrac|tfrac|sqrt|sum|prod|lim|ln|log)\b)/gu
const multilineMath = /\\(?:begin|substack)\b/u
const scanned = new WeakMap<Node, PrecedingSuggestion[]>()
const inlineRepairs = new WeakMap<Node, string | null>()

function repairInlineLatex(node: Node): string | null {
  const cached = inlineRepairs.get(node)
  if (cached !== undefined) return cached
  const original: string = node.attrs.value
  let repair: string | null = null
  if (!multilineMath.test(original)) {
    const latex = original.replace(repeatedCommandPrefix, '\\')
    if (latex !== original) {
      const preview = DOMSerializer.fromSchema(node.type.schema).serializeNode(node.type.create({ value: latex }))
      if (preview instanceof HTMLElement && !preview.querySelector('.katex-error')) repair = latex
    }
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
    suggestions.push({ kind: 'fraction', from, to, text, latex, cue, context: `${before.slice(-12)}${text}${after.slice(0, 18)}`.trim() })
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

export function samePrecedingSuggestion(a: PrecedingSuggestion, b: PrecedingSuggestion): boolean {
  return a.kind === b.kind && a.from === b.from && a.to === b.to && a.text === b.text && a.cue === b.cue
}

export function precedingSuggestions(state: EditorState): PrecedingSuggestion[] {
  const { $from } = state.selection
  const ignored = precedingReviewKey.getState(state) ?? []
  if (!$from.depth || $from.parent.type.name !== 'paragraph') return []

  const suggestions: PrecedingSuggestion[] = []
  const parentDepth = $from.depth - 1
  const index = $from.index(parentDepth)
  const previous = index ? $from.node(parentDepth).child(index - 1) : undefined
  if (previous?.type.name === 'paragraph') {
    const start = $from.before() - previous.nodeSize + 1
    suggestions.push(...scanParagraph(previous).map(({ from, to, ...item }) => ({ ...item, from: start + from, to: start + to })))
  }
  const start = $from.start()
  for (const { from, to, ...item } of scanParagraph($from.parent)) {
    if (to <= $from.parentOffset) suggestions.push({ ...item, from: start + from, to: start + to })
  }
  return suggestions.filter((item) => !ignored.some((old) => samePrecedingSuggestion(item, old)))
}

export function precedingReview(onChange: (state: EditorState) => void) {
  return $prose(() => new Plugin<PrecedingSuggestion[]>({
    key: precedingReviewKey,
    state: {
      init: () => [],
      apply(tr, ignored) {
        const rejected: PrecedingSuggestion | undefined = tr.getMeta(precedingReviewKey)
        if (rejected) return [...ignored, rejected]
        if (!tr.docChanged || !ignored.length) return ignored
        return ignored.flatMap((item) => {
          const from = tr.mapping.mapResult(item.from, 1)
          const to = tr.mapping.mapResult(item.to, -1)
          if (from.deleted || to.deleted || from.pos >= to.pos) return []
          if (item.kind === 'latex') {
            const node = tr.doc.nodeAt(from.pos)
            if (node?.type.name !== 'math_inline' || node.attrs.value !== item.text) return []
          } else if (tr.doc.textBetween(from.pos, to.pos, '\n', '\uFFFC') !== item.text) return []
          return [{ ...item, from: from.pos, to: to.pos }]
        })
      },
    },
    view(view) {
      onChange(view.state)
      return {
        update(view, previous) {
          const { state } = view
          if (state.doc !== previous.doc || !state.selection.eq(previous.selection)
            || precedingReviewKey.getState(state) !== precedingReviewKey.getState(previous)) onChange(state)
        },
      }
    },
  }))
}
