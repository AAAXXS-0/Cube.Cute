import { parserCtx } from '@milkdown/kit/core'
import { closeHistory } from '@milkdown/kit/prose/history'
import { DOMSerializer, Fragment, type Node } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import type { MarkdownAssistant } from './assistant.ts'
import type { ObserveActivity } from './diagnostics.ts'
import { formulaForCue } from './math-symbols.ts'
import { isReferenceNode } from './note-reference-model.ts'

interface Suggestion {
  position: number
  text: string
  formula?: { content: Fragment; preview: DocumentFragment }
}

export const suggestionKey = new PluginKey<Suggestion | null>('study-markdown-completion')
const completionDelayMs = 250

function leafText(node: Node): string {
  if (isReferenceNode(node)) return ''
  return node.type.name === 'math_inline' ? `$${node.attrs.value}$` : '\n'
}

function diagramCue(text: string): string | null {
  const cue = /^(?:(.*[。！；\n])\s*)?(?:(?:以下|下面)(?:是|为)\s*(?:Mermaid\s*)?流程图(?:例|示例)?|(?:请)?生成流程图|流程图)\s*[：:]$/isu
  const match = text.trim().match(cue)
  return match ? (match[1] ?? '').trim() : null
}

// Context adapted from Baram v0.8.0's ghost-text-prompt.ts (Apache-2.0).
// Modified to use the current Milkdown section and the existing diagram context.
function sectionContext(doc: Node, before: number) {
  const blocks: string[] = []
  let heading: string | undefined
  doc.forEach((node, offset) => {
    if (offset + node.nodeSize > before || node.type.spec.code) return
    const content = node.textBetween(0, node.content.size, '\n', leafText).trim()
    if (node.type.name === 'heading') {
      heading = content.slice(0, 300) || undefined
      blocks.length = 0
    } else if (content && diagramCue(content) === null) blocks.push(content)
  })
  const context = blocks.slice(-4).join('\n').slice(-4500)
  return { heading, context }
}

export function earlierText(doc: Node, before: number): string {
  return sectionContext(doc, before).context
}

interface InlineAssistantOptions {
  assistant: () => MarkdownAssistant
  formulaShortcutsEnabled: () => boolean
  proseCompletionEnabled: () => boolean
  diagramCueEnabled?: () => boolean
  inputMenuActive: (view: EditorView) => boolean
  openPrecedingReview: () => boolean
  isReviewTarget: (target: EventTarget | null) => boolean
  observeActivity?: ObserveActivity
  onDiagramCue: (description: string) => void
  onCompletionError: () => void
}

export function inlineAssistant(options: InlineAssistantOptions) {
  return $prose((ctx) => {
    let timer: number | undefined
    let request: AbortController | undefined
    let composing = false
    let activeAssistant = options.assistant()

    function enabled(view: EditorView) {
      return (options.formulaShortcutsEnabled() || options.proseCompletionEnabled()) && !options.inputMenuActive(view)
    }

    function cancel() {
      window.clearTimeout(timer)
      request?.abort()
    }

    function clear(view: EditorView) {
      cancel()
      if (suggestionKey.getState(view.state)) view.dispatch(view.state.tr.setMeta(suggestionKey, null))
    }

    function formulaContent(text: string): Fragment | undefined {
      if (!text.includes('$')) return
      // Keep spaces at either end when parsing an insertion inside a paragraph.
      const parsed = ctx.get(parserCtx)(`x${text}x`)
      if (parsed?.childCount !== 1 || parsed.firstChild?.type.name !== 'paragraph') return
      const content = parsed.firstChild.content.cut(1, parsed.firstChild.content.size - 1)
      const allowed: Node[] = []
      let hasFormula = false
      for (let index = 0; index < content.childCount; index++) {
        const node = content.child(index)
        if (node.type.name === 'math_inline') hasFormula = true
        else if (!node.isText) return
        allowed.push(node.mark([]))
      }
      if (hasFormula) return Fragment.fromArray(allowed)
    }

    function buildSuggestion(view: EditorView, position: number, line: string): Suggestion | undefined {
      const content = line.length <= 600 ? formulaContent(line) : undefined
      if (!content && line.includes('$\\')) return
      const suggestion: Suggestion = { position, text: Array.from(line).slice(0, 140).join('') }
      if (content) {
        const preview = document.createDocumentFragment()
        DOMSerializer.fromSchema(view.state.schema).serializeFragment(content, {}, preview)
        if (preview.querySelector('.katex-error')) return
        suggestion.formula = { content, preview }
        suggestion.text = line
      }
      return suggestion
    }

    function schedule(view: EditorView, immediate = false) {
      cancel()
      const { doc, selection } = view.state
      const cursor = selection instanceof TextSelection ? selection.$cursor : null
      if (!enabled(view) || !cursor || cursor.parent.type.name !== 'paragraph') return
      const prefix = cursor.parent.textBetween(0, cursor.parentOffset, '\n', leafText)
      if (prefix.trim().length < 2 || diagramCue(prefix) !== null) return

      const localFormula = formulaForCue(prefix)
      if (localFormula) {
        if (!options.formulaShortcutsEnabled()) return
        const suggestion = buildSuggestion(view, cursor.pos, localFormula)
        if (suggestion) {
          timer = window.setTimeout(() => {
            if (!view.isDestroyed && !composing && !view.composing && options.formulaShortcutsEnabled()
              && !options.inputMenuActive(view) && view.state.doc === doc && view.state.selection.eq(selection)) {
              view.dispatch(view.state.tr.setMeta(suggestionKey, suggestion))
            }
          }, immediate ? 0 : 10)
        }
        return
      }

      if (!options.proseCompletionEnabled()) return
      const suffix = cursor.parent.textBetween(cursor.parentOffset, cursor.parent.content.size, '\n', leafText).slice(0, 500)
      const isCurrent = () => !view.isDestroyed && !composing && !view.composing
        && (view.hasFocus() || options.isReviewTarget(view.dom.ownerDocument.activeElement))
        && options.proseCompletionEnabled() && !options.inputMenuActive(view)
        && view.state.doc === doc && view.state.selection.eq(selection)
      const queuedAt = performance.now()

      timer = window.setTimeout(async () => {
        if (!isCurrent()) return
        const controller = new AbortController()
        request = controller
        const activity = options.observeActivity?.({
          action: 'complete', source: activeAssistant.source ?? 'host', waitMs: Math.round(performance.now() - queuedAt),
        })
        try {
          const result = await activeAssistant.complete({
            prefix: prefix.slice(-1800),
            suffix: suffix || undefined,
            ...sectionContext(doc, cursor.before(1)),
          }, controller.signal, activity?.receive)
          const firstLine = result?.split(/\r?\n/, 1)[0] ?? ''
          const line = suffix ? firstLine : firstLine.trimEnd()
          if (controller.signal.aborted || !isCurrent()) {
            activity?.finish('cancelled')
            return
          }
          if (!line.trim()) {
            activity?.finish('empty', '没有可显示的补全')
            return
          }
          const suggestion = buildSuggestion(view, cursor.pos, line)
          if (!suggestion) {
            activity?.finish('error', line.includes('$\\') ? '补全未能解析为完整公式' : '公式无法渲染')
            return
          }
          view.dispatch(view.state.tr.setMeta(suggestionKey, suggestion))
          activity?.finish('success', '已显示建议')
        } catch {
          const cancelled = controller.signal.aborted || !isCurrent()
          activity?.finish(cancelled ? 'cancelled' : 'error')
          if (immediate && !cancelled) options.onCompletionError()
        }
      }, immediate ? 0 : completionDelayMs)
    }

    return new Plugin<Suggestion | null>({
      key: suggestionKey,
      state: {
        init: () => null,
        apply(tr, current, previous) {
          const next = tr.getMeta(suggestionKey)
          if (next !== undefined) return next
          return tr.docChanged || !previous.selection.eq(tr.selection) ? null : current
        },
      },
      props: {
        decorations(state) {
          const suggestion = suggestionKey.getState(state)
          if (!suggestion) return null
          return DecorationSet.create(state.doc, [Decoration.widget(suggestion.position, () => {
            const hint = document.createElement('span')
            hint.className = 'study-completion-ghost'
            if (suggestion.formula) hint.append(suggestion.formula.preview.cloneNode(true))
            else hint.textContent = suggestion.text
            hint.title = 'Tab 采纳，Esc 忽略'
            return hint
          }, { side: 1, marks: [], ignoreSelection: true, key: suggestion.text })])
        },
        handleDOMEvents: {
          compositionstart(view) {
            composing = true
            clear(view)
            return false
          },
          compositionend(view) {
            composing = false
            schedule(view)
            return false
          },
          blur(view, event) {
            if (!options.isReviewTarget(event.relatedTarget)) clear(view)
            return false
          },
          keydown(view, event) {
            if (event.isComposing || event.keyCode === 229 || view.composing || composing || options.inputMenuActive(view)) return false
            const suggestion = suggestionKey.getState(view.state)
            if (suggestion && event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
              event.preventDefault()
              const { position, text, formula } = suggestion
              const transaction = closeHistory(view.state.tr)
              if (formula) {
                transaction.replaceWith(position, position, formula.content)
                transaction.setSelection(TextSelection.create(transaction.doc, position + formula.content.size))
              } else transaction.insertText(text, position)
              view.dispatch(transaction.scrollIntoView())
              view.dispatch(closeHistory(view.state.tr))
              return true
            }
            if (event.key === 'Escape') clear(view)
            if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey) return false
            if (event.altKey) {
              const reviewOpened = options.openPrecedingReview()
              if (!reviewOpened && !enabled(view)) return false
              event.preventDefault()
              if (!reviewOpened) schedule(view, true)
              return true
            }
            const { doc, selection } = view.state
            const { $from } = selection
            if (!selection.empty || $from.depth !== 1 || $from.parent.type.name !== 'paragraph' || $from.parentOffset !== $from.parent.content.size) return false
            const cue = (options.diagramCueEnabled?.() ?? true)
              ? diagramCue($from.parent.textBetween(0, $from.parent.content.size, '\n', '\n'))
              : null
            if (cue !== null) {
              const context = cue || earlierText(doc, $from.before(1))
              queueMicrotask(() => {
                if (!view.isDestroyed) options.onDiagramCue(context)
              })
            }
            return false
          },
        },
      },
      view: () => ({
        update(view, previous) {
          const assistant = options.assistant()
          if (activeAssistant !== assistant) {
            activeAssistant = assistant
            cancel()
          }
          if (view.state.doc !== previous.doc && !suggestionKey.getState(view.state)) schedule(view)
          else if (view.state.doc !== previous.doc) cancel()
          else if (!view.state.selection.eq(previous.selection) || !enabled(view)) cancel()
        },
        destroy: cancel,
      }),
    })
  })
}
