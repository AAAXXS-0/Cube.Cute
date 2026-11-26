import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { isMermaidBlock } from './mermaid.ts'

const foldKey = new PluginKey<ReadonlySet<number>>('study-mermaid-fold')

function showCode(view: EditorView, position: number) {
  const block = view.nodeDOM(position)
  if (!(block instanceof HTMLElement)) return
  const host = block.querySelector('.codemirror-host')
  if (host?.classList.contains('hidden')) block.querySelector<HTMLButtonElement>('.preview-toggle-button')?.click()
  window.requestAnimationFrame(() => block.querySelector<HTMLElement>('.cm-content')?.focus())
}

function summary(expanded: boolean, view: EditorView, getPos: () => number | undefined) {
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
      showCode(view, position)
    })
    row.append(source)
  }
  return row
}

export const mermaidFold = $prose(() => new Plugin<ReadonlySet<number>>({
  key: foldKey,
  state: {
    init: () => new Set(),
    apply(tr, folded) {
      const toggled: number | undefined = tr.getMeta(foldKey)
      if (!tr.docChanged && toggled === undefined) return folded
      const next = new Set<number>()
      for (const old of folded) {
        const position = tr.mapping.mapResult(old, 1)
        if (!position.deleted && isMermaidBlock(tr.doc.nodeAt(position.pos))) next.add(position.pos)
      }
      if (toggled !== undefined && isMermaidBlock(tr.doc.nodeAt(toggled))) {
        if (next.has(toggled)) next.delete(toggled)
        else next.add(toggled)
      }
      return next
    },
  },
  props: {
    decorations(state) {
      const folded = foldKey.getState(state)
      const decorations: Decoration[] = []
      state.doc.descendants((node, position) => {
        if (isMermaidBlock(node)) {
          const expanded = !folded?.has(position)
          decorations.push(Decoration.widget(position, (view, getPos) => summary(expanded, view, getPos), {
            key: `study-mermaid-${position}-${expanded}`, side: -1, stopEvent: () => true, ignoreSelection: true,
          }))
          if (!expanded) decorations.push(Decoration.node(position, position + node.nodeSize, { class: 'study-mermaid-folded' }))
        }
        return !node.isTextblock
      })
      return DecorationSet.create(state.doc, decorations)
    },
  },
}))
