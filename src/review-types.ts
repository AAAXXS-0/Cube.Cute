export const reviewBlockLimit = 1800
export const reviewSuggestionLimit = 3

export interface ReviewRange {
  from: number
  to: number
}

export interface ReviewBlock {
  id: number
  text: string
  target: boolean
  diagram: boolean
  targets?: ReviewRange[]
}

export interface ReviewRequest {
  blocks: ReviewBlock[]
}

interface ReviewTarget {
  blockId: number
  original: string
  reason: string
}

export type ReviewSuggestion =
  | (ReviewTarget & { kind: 'emphasis' })
  | (ReviewTarget & { kind: 'formula' | 'diagram'; replacement: string })

export function isReviewRequest(data: Record<string, unknown>): data is Record<string, unknown> & ReviewRequest {
  const blocks = data.blocks
  if (!Array.isArray(blocks) || blocks.length === 0 || blocks.length > 2) return false
  return blocks.every((block, index) => block && block.id === index + 1
    && typeof block.text === 'string' && block.text.length > 0 && block.text.length <= reviewBlockLimit
    && typeof block.target === 'boolean' && typeof block.diagram === 'boolean'
    && validReviewTargets(block))
    && blocks.some((block) => block.target)
}

function validReviewTargets({ targets, target, text }: ReviewBlock) {
  if (targets === undefined) return true
  return target && Array.isArray(targets) && targets.length > 0 && targets.length <= text.length
    && targets.every((range, index) => range && Number.isInteger(range.from) && Number.isInteger(range.to)
      && range.from >= (targets[index - 1]?.to ?? 0) && range.from < range.to && range.to <= text.length)
}

export function parseReviewSuggestions(result: string | null): ReviewSuggestion[] {
  if (!result) return []
  const text = result.trim()
  const json = text.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i)?.[1] ?? text
  const items: unknown = JSON.parse(json)
  if (!Array.isArray(items)) throw new Error('前序检查回复需要是 JSON 数组。')

  return items.slice(0, reviewSuggestionLimit).flatMap((item): ReviewSuggestion[] => {
    if (!item || ![1, 2].includes(item.blockId)
      || typeof item.original !== 'string' || !item.original.trim() || item.original.length > 300
      || typeof item.reason !== 'string' || !item.reason.trim() || item.reason.length > 180) return []
    const target = { blockId: item.blockId, original: item.original, reason: item.reason.trim() }
    if (item.kind === 'emphasis') return [{ ...target, kind: 'emphasis' }]
    if ((item.kind === 'formula' || item.kind === 'diagram') && typeof item.replacement === 'string') {
      const replacement = item.replacement.trim()
      const max = item.kind === 'formula' ? 600 : 3000
      if (replacement && replacement.length <= max) return [{ ...target, kind: item.kind, replacement }]
    }
    return []
  })
}
