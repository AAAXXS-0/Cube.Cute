import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'

export interface EditorHighlight {
  id: string
  quote: string
  severity: 'low' | 'medium' | 'high'
  category?: 'supplement' | 'misunderstanding' | 'error' | 'insufficient_basis'
  resolved?: boolean
}

export const highlightsKey = new PluginKey<readonly EditorHighlight[]>('study-feedback-highlights')

interface TextPiece {
  pos: number
  offset: number
  end: number
  isText: boolean
}

function findQuoteInBlock(block: ProseNode, blockPos: number, quote: string): { from: number; to: number } | undefined {
  const pieces: TextPiece[] = []
  let text = ''
  block.forEach((child, offset) => {
    const value = child.isText ? child.text! : child.type.name === 'math_inline' ? `$${child.attrs.value}$` : '\uFFFC'
    const end = text.length + value.length
    pieces.push({ pos: blockPos + 1 + offset, offset: text.length, end, isText: child.isText })
    text += value
  })
  const start = text.indexOf(quote)
  if (start < 0) return
  const end = start + quote.length
  const first = pieces.find((piece) => piece.offset <= start && start < piece.end)
  const last = pieces.find((piece) => piece.offset < end && end <= piece.end)
  if (!first || !last) return
  const from = first.isText ? first.pos + start - first.offset : first.pos
  const to = last.isText ? last.pos + end - last.offset : last.pos + (last.end - last.offset)
  return from < to ? { from, to } : undefined
}

function buildHighlightDecorations(doc: ProseNode, highlights: readonly EditorHighlight[]): DecorationSet {
  const active = highlights.filter((item) => !item.resolved && item.quote.trim().length > 0)
  if (!active.length) return DecorationSet.empty
  const decorations: Decoration[] = []
  for (const item of active) {
    let matched = false
    doc.descendants((node, pos) => {
      if (matched || !node.isTextblock) return !matched
      const range = findQuoteInBlock(node, pos, item.quote)
      if (!range) return false
      matched = true
      decorations.push(Decoration.inline(range.from, range.to, {
        class: `study-feedback-highlight study-highlight-${item.severity}`,
        'data-highlight-id': item.id,
        'data-severity': item.severity,
        ...(item.category ? { 'data-category': item.category } : {}),
      }))
      return false
    })
  }
  return decorations.length ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

export function highlightsPlugin(
  initial: readonly EditorHighlight[] = [],
  onHighlightClick?: (highlightId: string) => void,
) {
  return $prose(() => new Plugin<readonly EditorHighlight[]>({
    key: highlightsKey,
    state: {
      init: () => initial,
      apply(tr, current) {
        const next = tr.getMeta(highlightsKey)
        return next !== undefined ? next : current
      },
    },
    props: {
      decorations: (state) => buildHighlightDecorations(state.doc, highlightsKey.getState(state) ?? []),
      handleDOMEvents: {
        click(_view, event) {
          if (!(event.target instanceof Element)) return false
          const target = event.target.closest<HTMLElement>('[data-highlight-id]')
          const id = target?.dataset.highlightId
          if (!id) return false
          onHighlightClick?.(id)
          return false
        },
      },
    },
  }))
}
