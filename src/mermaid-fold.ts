import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey, type EditorState } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { isMermaidBlock } from './mermaid.ts'

const foldKey = new PluginKey<ReadonlySet<number>>('study-mermaid-fold')

interface MermaidBlock { position: number; node: ProseNode }
const blockCache = new WeakMap<ProseNode, MermaidBlock[]>()
const signatureCache = new WeakMap<ProseNode, string>()

function mermaidBlocks(doc: ProseNode) {
  const cached = blockCache.get(doc)
  if (cached) return cached
  const blocks: MermaidBlock[] = []
  doc.descendants((node, position) => {
    if (isMermaidBlock(node)) blocks.push({ position, node })
    return !node.isTextblock
  })
  blockCache.set(doc, blocks)
  return blocks
}

export function diagramSignatureFromCode(raw: string): string {
  const source = raw.replace(/\r\n/g, '\n').trimEnd()
  // FNV-1a helps match a diagram after a Markdown reparse without storing its code twice.
  let hash = 0xcbf29ce484222325n
  for (let i = 0; i < source.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(source.charCodeAt(i))) * 0x100000001b3n)
  }
  return hash.toString(36)
}

function diagramSignature(node: ProseNode) {
  const cached = signatureCache.get(node)
  if (cached) return cached
  const signature = diagramSignatureFromCode(node.textContent)
  signatureCache.set(node, signature)
  return signature
}

function diagramKeys(doc: ProseNode) {
  const occurrences = new Map<string, number>()
  return mermaidBlocks(doc).map(({ node, position }) => {
    const signature = diagramSignature(node)
    const occurrence = occurrences.get(signature) ?? 0
    occurrences.set(signature, occurrence + 1)
    return { position, key: signature + ':' + occurrence }
  })
}

export function getMermaidFolds(state: EditorState): string[] {
  const folded = foldKey.getState(state)
  return folded?.size ? diagramKeys(state.doc).filter(({ position }) => folded.has(position)).map(({ key }) => key) : []
}

export function mermaidFoldStates(doc: ProseNode, keys: readonly string[]) {
  const saved = new Set(Array.isArray(keys) ? keys : [])
  return saved.size
    ? diagramKeys(doc).map(({ position, key }) => ({ position, folded: saved.has(key) }))
    : mermaidBlocks(doc).map(({ position }) => ({ position, folded: false }))
}

export function restoreMermaidFolds(view: EditorView, keys: readonly string[]) {
  const folded = new Set(mermaidFoldStates(view.state.doc, keys).filter(({ folded }) => folded).map(({ position }) => position))
  const previous = foldKey.getState(view.state)
  if (previous?.size === folded.size && [...folded].every((position) => previous.has(position))) return
  view.dispatch(view.state.tr.setMeta(foldKey, folded))
}

function showCode(view: EditorView, position: number) {
  const block = view.nodeDOM(position)
  if (!(block instanceof HTMLElement)) return
  const host = block.querySelector('.codemirror-host')
  if (host?.classList.contains('hidden')) block.querySelector<HTMLButtonElement>('.preview-toggle-button')?.click()
  window.requestAnimationFrame(() => block.querySelector<HTMLElement>('.cm-content')?.focus())
}

function summary(expanded: boolean, view: EditorView, getPos: () => number | undefined, onFoldChange: () => void) {
  const row = document.createElement('div')
  row.className = 'study-mermaid-summary'
  row.contentEditable = 'false'
  row.dataset.mermaidPosition = String(getPos())
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'study-mermaid-toggle'
  toggle.setAttribute('aria-expanded', String(expanded))
  toggle.title = expanded ? '收起流程图' : '展开流程图'
  const arrow = document.createElement('span')
  arrow.setAttribute('aria-hidden', 'true')
  arrow.textContent = expanded ? '▾' : '▸'
  toggle.append(arrow, 'Mermaid 流程图')
  toggle.addEventListener('click', () => {
    const position = getPos()
    if (position === undefined) return
    view.dispatch(view.state.tr.setMeta(foldKey, position))
    onFoldChange()
    view.dom.querySelector<HTMLButtonElement>(`[data-mermaid-position="${position}"] .study-mermaid-toggle`)?.focus()
  })
  row.append(toggle)
  if (!expanded) {
    const source = document.createElement('button')
    source.type = 'button'
    source.textContent = '查看代码'
    source.addEventListener('click', () => {
      const position = getPos()
      if (position === undefined) return
      view.dispatch(view.state.tr.setMeta(foldKey, position))
      onFoldChange()
      showCode(view, position)
    })
    row.append(source)
  }
  return row
}

export function createMermaidFold(button: HTMLButtonElement, enabled: () => boolean, onFoldChange: () => void) {
  function updateButton(view: EditorView) {
    const total = mermaidBlocks(view.state.doc).length
    button.hidden = !enabled() || total === 0
    button.disabled = total === (foldKey.getState(view.state)?.size ?? 0)
  }

  const plugin = $prose(() => new Plugin<ReadonlySet<number>>({
    key: foldKey,
    state: {
      init: () => new Set(),
      apply(tr, folded) {
        const change: number | ReadonlySet<number> | undefined = tr.getMeta(foldKey)
        if (typeof change === 'object') return change
        if (!tr.docChanged && change === undefined) return folded
        const next = new Set<number>()
        for (const old of folded) {
          const position = tr.mapping.mapResult(old, 1)
          if (!position.deleted && isMermaidBlock(tr.doc.nodeAt(position.pos))) next.add(position.pos)
        }
        if (change !== undefined && isMermaidBlock(tr.doc.nodeAt(change))) {
          if (next.has(change)) next.delete(change)
          else next.add(change)
        }
        return next
      },
    },
    props: {
      decorations(state) {
        const folded = foldKey.getState(state)
        const decorations: Decoration[] = []
        for (const { node, position } of mermaidBlocks(state.doc)) {
          const expanded = !folded?.has(position)
          decorations.push(Decoration.widget(position, (view, getPos) => summary(expanded, view, getPos, onFoldChange), {
            key: 'study-mermaid-' + position + '-' + expanded, side: -1, stopEvent: () => true, ignoreSelection: true,
          }))
          if (!expanded) decorations.push(Decoration.node(position, position + node.nodeSize, { class: 'study-mermaid-folded' }))
        }
        return DecorationSet.create(state.doc, decorations)
      },
    },
    view(view) {
      const controller = new AbortController()
      button.addEventListener('click', () => {
        const folded = new Set(mermaidBlocks(view.state.doc).map(({ position }) => position))
        view.dispatch(view.state.tr.setMeta(foldKey, folded))
        onFoldChange()
      }, { signal: controller.signal })
      updateButton(view)
      return {
        update(view, previous) {
          if (view.state.doc !== previous.doc || foldKey.getState(view.state) !== foldKey.getState(previous)) updateButton(view)
        },
        destroy() { controller.abort() },
      }
    },
  }))
  return { plugin, updateButton }
}
