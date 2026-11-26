import type { Node } from '@milkdown/kit/prose/model'
import type { EditorView } from '@milkdown/kit/prose/view'
import type { MarkdownAssistant } from './assistant.ts'
import type { ObserveActivity } from './diagnostics.ts'
import { renderMermaidSvg, validateFlowchart } from './mermaid.ts'
import {
  canInsertReviewDiagram, canRenderInlineLatex, matchesPrecedingSource, precedingReviewKey,
  recentReviewParagraphs, reviewLeafText, samePrecedingTarget,
  type PrecedingReviewUpdate, type PrecedingSuggestion, type ReviewParagraph,
} from './preceding-review.ts'
import { reviewBlockLimit, type ReviewBlock, type ReviewSuggestion } from './review-types.ts'

const reviewDelayMs = 1200

interface InlinePiece {
  node: Node
  pos: number
  offset: number
  end: number
}

interface ParagraphSnapshot extends ReviewParagraph {
  input: ReviewBlock
  pieces: InlinePiece[]
  clipped: number
}

function snapshotParagraph(doc: Node, paragraph: ReviewParagraph, target: boolean, id: number): ParagraphSnapshot | null {
  const { node, through, pos } = paragraph
  const pieces: InlinePiece[] = []
  let text = ''
  node.forEach((child, offset) => {
    if (offset >= through) return
    const value = child.isText ? child.text!.slice(0, through - offset) : reviewLeafText(child)
    const end = text.length + value.length
    pieces.push({ node: child, pos: pos + 1 + offset, offset: text.length, end })
    text += value
  })
  let clipped = Math.max(0, text.length - reviewBlockLimit)
  const cutPiece = pieces.find((piece) => !piece.node.isText && piece.offset < clipped && clipped < piece.end)
  if (cutPiece) clipped = cutPiece.end
  text = text.slice(clipped)
  if (text.trim().length < 2) return null

  const diagram = clipped === 0 && through === node.content.size && canInsertReviewDiagram(doc, pos + node.nodeSize)
  return { ...paragraph, clipped, pieces, input: { id, text, target, diagram } }
}

async function prepareSuggestion(doc: Node, block: ParagraphSnapshot, suggestion: ReviewSuggestion): Promise<PrecedingSuggestion | undefined> {
  const { original, reason } = suggestion
  const text = block.input.text
  const match = text.indexOf(original)
  if (match < 0 || text.indexOf(original, match + 1) >= 0) return
  const base = { text: original, context: reason, source: 'model' as const }
  if (suggestion.kind === 'diagram') {
    if (!block.input.diagram) return
    try {
      const code = await validateFlowchart(suggestion.replacement)
      const svg = await renderMermaidSvg(code)
      return { ...base, kind: 'diagram', from: block.pos, to: block.pos + block.node.nodeSize, anchor: text, code, svg }
    } catch {
      return
    }
  }

  const start = match + block.clipped
  const end = start + original.length
  const first = block.pieces.find((piece) => piece.offset <= start && start < piece.end)
  const last = block.pieces.find((piece) => piece.offset < end && end <= piece.end)
  if (!first || !last) return
  if (suggestion.kind === 'formula') {
    const latex = suggestion.replacement
    if (/^\$|[\r\n]/.test(latex)) return
    if (first === last && first.node.type.name === 'math_inline' && start === first.offset && end === first.end) {
      const previous: string = first.node.attrs.value
      if (latex === previous || !canRenderInlineLatex(doc.type.schema, latex)) return
      return { ...base, kind: 'latex', from: first.pos, to: first.pos + first.node.nodeSize, text: previous, latex }
    }
    if ((!first.node.isText && start !== first.offset) || (!last.node.isText && end !== last.end)
      || !canRenderInlineLatex(doc.type.schema, latex)) return
    const from = first.node.isText ? first.pos + start - first.offset : first.pos
    const to = last.node.isText ? last.pos + end - last.offset : last.pos + last.node.nodeSize
    const item: PrecedingSuggestion = { ...base, kind: first === last ? 'formula' : 'equation', from, to, latex }
    return matchesPrecedingSource(doc, item) ? item : undefined
  }
  if (!first.node.isText || !last.node.isText) return
  const item = { ...base, kind: 'emphasis' as const, from: first.pos + start - first.offset, to: last.pos + end - last.offset }
  return matchesPrecedingSource(doc, item) ? item : undefined
}

type ReviewProgress = 'idle' | 'checking' | 'error'

interface ModelReviewOptions {
  assistant: () => MarkdownAssistant
  enabled: (view: EditorView) => boolean
  focused: (view: EditorView) => boolean
  onProgress: (view: EditorView, progress: ReviewProgress) => void
  observeActivity?: ObserveActivity
}

export function createModelReview(options: ModelReviewOptions) {
  let timer: number | undefined
  let running: { controller: AbortController; doc: Node; cursor: number } | undefined
  let reviewed = new WeakMap<Node, number>()

  function cancel(view?: EditorView) {
    window.clearTimeout(timer)
    running?.controller.abort()
    running = undefined
    if (view) options.onProgress(view, 'idle')
  }

  function reset(view: EditorView) {
    cancel(view)
    reviewed = new WeakMap<Node, number>()
  }

  function schedule(view: EditorView, immediate = false) {
    const assistant = options.assistant()
    if (!assistant.review) return
    if (!options.enabled(view)) { cancel(view); return }
    const { doc, selection } = view.state
    if (immediate && running?.doc === doc && running.cursor === selection.from) return
    cancel(view)
    const paragraphs = recentReviewParagraphs(view.state)
    if (!paragraphs.some(({ node, through }) => through > (reviewed.get(node) ?? 0))) return
    const queuedAt = performance.now()

    const review = assistant.review.bind(assistant)
    timer = window.setTimeout(async () => {
      if (view.isDestroyed || view.state.doc !== doc || !options.enabled(view)
        || options.assistant() !== assistant || view.composing || (!immediate && !options.focused(view))) return
      const blocks: ParagraphSnapshot[] = []
      for (const paragraph of paragraphs) {
        const target = paragraph.through > (reviewed.get(paragraph.node) ?? 0)
        const snapshot = snapshotParagraph(doc, paragraph, target, blocks.length + 1)
        if (snapshot) blocks.push(snapshot)
      }
      const targets = blocks.filter((block) => block.input.target)
      if (!targets.length) return

      const controller = new AbortController()
      running = { controller, doc, cursor: selection.from }
      const current = () => !view.isDestroyed && !controller.signal.aborted
        && view.state.doc === doc && options.enabled(view) && options.assistant() === assistant
      options.onProgress(view, 'checking')
      const activity = options.observeActivity?.({
        action: 'review', source: assistant.source ?? 'host', waitMs: Math.round(performance.now() - queuedAt),
      })
      try {
        const results = await review({ blocks: blocks.map(({ input }) => input) }, controller.signal, activity?.receive)
        const items: PrecedingSuggestion[] = []
        for (const result of results) {
          if (!current()) break
          const block = targets.find(({ input }) => input.id === result.blockId)
          if (!block || (result.kind === 'diagram' && items.some((item) => item.kind === 'diagram'))) continue
          const item = await prepareSuggestion(doc, block, result)
          if (item && !items.some((other) => samePrecedingTarget(other, item))) items.push(item)
        }
        if (!current()) {
          activity?.finish('cancelled')
          if (!view.isDestroyed && running?.controller === controller) options.onProgress(view, 'idle')
          return
        }
        for (const block of targets) reviewed.set(block.node, block.through)
        const update: PrecedingReviewUpdate = {
          type: 'model', items, ranges: targets.map(({ pos, node }) => ({ from: pos, to: pos + node.nodeSize })),
        }
        view.dispatch(view.state.tr.setMeta(precedingReviewKey, update))
        options.onProgress(view, 'idle')
        activity?.finish(items.length ? 'success' : 'empty', items.length ? `找到 ${items.length} 处可定位建议` : '没有可定位的建议')
      } catch {
        const active = current()
        activity?.finish(active ? 'error' : 'cancelled')
        if (active) options.onProgress(view, 'error')
        else if (!view.isDestroyed && running?.controller === controller) options.onProgress(view, 'idle')
      } finally {
        if (running?.controller === controller) running = undefined
      }
    }, immediate ? 0 : reviewDelayMs)
  }

  return { schedule, cancel, reset }
}
