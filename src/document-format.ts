import type { MarkdownNode, Root } from '@milkdown/kit/transformer'

export const documentFormatLimit = 50_000
export const documentFormatBlockLimit = 500
const editLimit = 64

type HeadingLevel = 2 | 3 | 4

export interface DocumentFormatBlock {
  id: number
  kind: string
  markdown: string
  headingLevel?: number
  canMakeHeading: boolean
}

export interface DocumentFormatRequest {
  blocks: DocumentFormatBlock[]
  thinking: boolean
}

export type DocumentFormatEdit =
  | { kind: 'heading-before'; blockId: number; level: HeadingLevel; title: string }
  | { kind: 'make-heading'; blockId: number; level: HeadingLevel }

interface LocatedBlock {
  input: DocumentFormatBlock
  from: number
  to: number
  headingBody?: string
  indentation: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object') return value as Record<string, unknown>
}

export function isDocumentFormatRequest(data: Record<string, unknown>): data is Record<string, unknown> & DocumentFormatRequest {
  if (typeof data.thinking !== 'boolean' || !Array.isArray(data.blocks) || !data.blocks.length
    || data.blocks.length > documentFormatBlockLimit) return false
  let length = 0
  return data.blocks.every((value, index) => {
    const block = record(value)
    if (!block || block.id !== index + 1 || typeof block.kind !== 'string' || !/^[a-zA-Z]{1,32}$/.test(block.kind)
      || typeof block.markdown !== 'string' || !block.markdown || typeof block.canMakeHeading !== 'boolean') return false
    const level = block.headingLevel
    if (level !== undefined && (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 6)) return false
    length += block.markdown.length
    return length <= documentFormatLimit
  })
}

function titleText(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return
  return value.trim() || undefined
}

export function parseDocumentFormatEdits(result: string | null): DocumentFormatEdit[] {
  const text = result?.trim()
  if (!text) throw new Error('模型没有返回全文整理方案，可以重试。')
  const json = text.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i)?.[1] ?? text
  let items: unknown
  try { items = JSON.parse(json) } catch { throw new Error('模型返回的全文整理方案无法读取，可以重试。') }
  if (!Array.isArray(items) || items.length > editLimit) throw new Error('模型返回的全文整理方案超出范围，可以重试。')
  const seen = new Set<number>()
  return items.map((value): DocumentFormatEdit => {
    const item = record(value)
    const { blockId, kind, level } = item ?? {}
    if (typeof blockId !== 'number' || !Number.isInteger(blockId) || blockId < 1 || seen.has(blockId)
      || (level !== 2 && level !== 3 && level !== 4)) {
      throw new Error('模型返回的章节位置或层级无效，可以重试。')
    }
    seen.add(blockId)
    if (kind === 'heading-before') {
      const title = titleText(item?.title)
      if (title) return { kind, blockId, level, title }
    }
    if (kind === 'make-heading') return { kind, blockId, level }
    throw new Error('模型返回的章节调整无效，可以重试。')
  })
}

function locateBlocks(markdown: string, tree: Root): LocatedBlock[] {
  return (tree.children as MarkdownNode[]).flatMap((node, index): LocatedBlock[] => {
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined || start >= end) return []
    const from = start ? markdown.lastIndexOf('\n', start - 1) + 1 : 0
    const text = markdown.slice(from, end)
    const indentation = text.match(/^[ \t]*/)?.[0] ?? ''
    const headingLevel = node.type === 'heading' && typeof node.depth === 'number' ? node.depth : undefined
    let headingBody: string | undefined
    if (headingLevel !== undefined && headingLevel > 1) {
      headingBody = text.match(/^[ \t]*#{1,6}[ \t]+([^\r\n]+)$/)?.[1]
        ?? text.match(/^[ \t]*([^\r\n]+)\r?\n[ \t]*[-=]+[ \t]*$/)?.[1]
    } else if (node.type === 'paragraph' && text.length <= 80 && !/[\r\n]/.test(text)) headingBody = text.trim()
    return [{
      from, to: end, headingBody, indentation,
      input: { id: index + 1, kind: node.type, markdown: text, headingLevel, canMakeHeading: !!headingBody },
    }]
  })
}

export function prepareDocumentFormat(markdown: string, tree: Root, thinking: boolean) {
  const located = locateBlocks(markdown, tree)
  const request: DocumentFormatRequest = { blocks: located.map(({ input }) => input), thinking }
  const byId = new Map(located.map((block) => [block.input.id, block]))
  const newline = markdown.includes('\r\n') ? '\r\n' : '\n'

  function apply(edits: DocumentFormatEdit[]) {
    const patches = edits.map((edit) => {
      const block = byId.get(edit.blockId)
      if (!block) throw new Error('章节建议的位置在当前笔记中找不到，可以重试。')
      const prefix = '#'.repeat(edit.level) + ' '
      if (edit.kind === 'heading-before') {
        if (block.input.headingLevel === 1) throw new Error('章节建议落在一级标题之前，可以重试。')
        // A model title is plain text, even when it contains Markdown punctuation.
        const title = edit.title.replace(/[\\`*_[\]<>$#~&!]/g, '\\$&')
        return { from: block.from, to: block.from, value: prefix + title + newline + newline }
      }
      if (!block.headingBody) throw new Error('章节建议选中了无法直接变为标题的段落，可以重试。')
      const value = block.indentation + prefix + block.headingBody
      return { from: block.from, to: block.to, value }
    }).sort((a, b) => b.from - a.from)
    return patches.reduce((value, patch) => value.slice(0, patch.from) + patch.value + value.slice(patch.to), markdown)
  }

  function localEdits(): DocumentFormatEdit[] {
    return located.flatMap(({ input, headingBody }): DocumentFormatEdit[] => {
      if (input.kind !== 'paragraph' || !headingBody) return []
      const chapter = /^第[\d一二三四五六七八九十百零〇两]+([章节])[ \t　：:、.]+\S/u.exec(headingBody)
      return chapter ? [{ kind: 'make-heading', blockId: input.id, level: chapter[1] === '章' ? 2 : 3 }] : []
    })
  }

  return { request, apply, localEdits }
}

const protectedKinds = new Set(['code', 'math', 'inlineMath', 'inlineCode', 'html', 'link', 'image', 'definition', 'linkReference', 'imageReference'])

export function keepsMarkdownContent(before: Root, after: Root) {
  function items(root: Root) {
    const values: string[] = []
    function collect(node: MarkdownNode) {
      if (protectedKinds.has(node.type)) {
        values.push(JSON.stringify([node.type, node.value, node.lang, node.meta, node.url, node.title, node.alt, node.identifier]))
      }
      node.children?.forEach(collect)
    }
    collect(root as MarkdownNode)
    return values
  }
  const next = items(after)
  let position = 0
  for (const item of items(before)) {
    position = next.indexOf(item, position) + 1
    if (!position) return false
  }
  return true
}
