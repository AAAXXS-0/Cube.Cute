import { languages } from '@codemirror/language-data'
import { CrepeBuilder } from '@milkdown/crepe/builder'
import { blockEdit } from '@milkdown/crepe/feature/block-edit'
import { codeMirror } from '@milkdown/crepe/feature/code-mirror'
import { cursor } from '@milkdown/crepe/feature/cursor'
import { latex } from '@milkdown/crepe/feature/latex'
import { linkTooltip } from '@milkdown/crepe/feature/link-tooltip'
import { listItem } from '@milkdown/crepe/feature/list-item'
import { placeholder } from '@milkdown/crepe/feature/placeholder'
import { table } from '@milkdown/crepe/feature/table'
import { toolbar as selectionToolbar } from '@milkdown/crepe/feature/toolbar'
import { codeBlockConfig } from '@milkdown/kit/component/code-block'
import { editorViewCtx, editorViewOptionsCtx, parserCtx, remarkCtx, remarkStringifyOptionsCtx, serializerCtx } from '@milkdown/kit/core'
import { redoCommand, undoCommand } from '@milkdown/kit/plugin/history'
import {
  createCodeBlockCommand, toggleEmphasisCommand, toggleStrongCommand,
  wrapInBulletListCommand, wrapInHeadingCommand,
} from '@milkdown/kit/preset/commonmark'
import { closeHistory } from '@milkdown/kit/prose/history'
import { DOMSerializer, type Node as ProseNode } from '@milkdown/kit/prose/model'
import { Selection, TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { callCommand, replaceAll } from '@milkdown/kit/utils'
import './editor.css'
import { createLocalMarkdownAssistant, fencedCode, formatMarkdown, type MarkdownAssistant } from './assistant.ts'
import type { ObserveActivity } from './diagnostics.ts'
import {
  documentFormatBlockLimit, documentFormatLimit, isDocumentFormatRequest, keepsMarkdownContent, prepareDocumentFormat,
} from './document-format.ts'
import { createFormatPreview } from './format-preview.ts'
import { highlightsKey, highlightsPlugin, type EditorHighlight } from './highlights.ts'
import { earlierText, inlineAssistant, suggestionKey } from './inline-assistant.ts'
import { createMathCompletion, insertVisualMath } from './math-completion.ts'
import { searchMathSymbols, type MathChoice } from './math-symbols.ts'
import { mermaidCodePreview, validateFlowchart } from './mermaid.ts'
import { createMermaidFold, getMermaidFolds, restoreMermaidFolds } from './mermaid-fold.ts'
import { createModelReview } from './model-review.ts'
import { createNoteOutline } from './note-outline.ts'
import { preservesReferences, referenceBoundary, referenceLink, referenceMarkdown } from './note-reference-model.ts'
import { createNoteReferences, upgradeReferenceLabels, type ExternalReferenceCandidate } from './note-references.ts'
import {
  precedingReview, precedingReviewKey, precedingSuggestions, samePrecedingSuggestion, samePrecedingTarget,
  type FormulaSuggestion, type PrecedingReviewUpdate, type PrecedingSuggestion,
} from './preceding-review.ts'
import { renderStudyMarkdownStatic, type StaticMarkdownRenderOptions } from './static-render.ts'

export type EditorMode = 'standalone' | 'card' | 'exam'
export type { EditorHighlight, ExternalReferenceCandidate, StaticMarkdownRenderOptions }
export { renderStudyMarkdownStatic }

export interface StudyMarkdownEditorOptions {
  markdown?: string
  mermaidFolds?: readonly string[]
  assistant?: MarkdownAssistant
  onChange?: (markdown: string) => void
  onMermaidFoldChange?: () => void
  observeActivity?: ObserveActivity
  mode?: EditorMode
  enableFormulaShortcuts?: boolean
  enableProseCompletion?: boolean
  enableAutoReview?: boolean
  popupContainer?: HTMLElement
  externalReferences?: (keyword: string) => Promise<readonly ExternalReferenceCandidate[]>
  onSelectExternalReference?: (candidate: ExternalReferenceCandidate) => void
  highlights?: readonly EditorHighlight[]
  onHighlightClick?: (highlightId: string) => void
  onFinishExpression?: (markdown: string) => void
  onBlur?: (markdown: string) => void
}

export interface StudyMarkdownEditor {
  getMarkdown(): string
  getMermaidFolds(): string[]
  setMarkdown(markdown: string, options?: { resetHistory?: boolean; mermaidFolds?: readonly string[] }): void
  setAssistant(assistant: MarkdownAssistant): void
  setHighlights(highlights: readonly EditorHighlight[]): void
  focus(): void
  destroy(): Promise<void>
}

interface FormatRange {
  from: number
  to: number
}

interface FormatProposal {
  before: string
  after: string
  range?: FormatRange
  doc?: ProseNode
  sourceMode: boolean
  wholeDocument?: boolean
}

const layout = `
  <div class="study-editor-workspace">
    <section class="study-document" aria-label="笔记编辑器">
      <header class="study-document-header">
        <span class="study-document-label">当前笔记</span>
        <div class="study-document-controls" data-part="document-controls">
          <button type="button" class="study-mermaid-collapse" data-part="collapse-diagrams" hidden>全部收起流程图</button>
          <button type="button" class="study-compact-format" data-part="compact-format" hidden>整理排版</button>
          <button type="button" class="study-symbol-toggle" data-part="symbols" aria-expanded="false" title="在正文输入 #M 搜索数学符号">数学符号</button>
          <div class="study-view-switch" role="group" aria-label="编辑模式">
            <button type="button" data-part="visual-tab" aria-pressed="true">可视编辑</button>
            <button type="button" data-part="source-tab" aria-pressed="false">Markdown</button>
          </div>
        </div>
      </header>
      <form class="study-symbol-picker" data-part="symbol-picker" hidden>
        <label>搜索数学符号<input type="search" data-part="symbol-query" placeholder="无穷、分数、矩阵…" autocomplete="off"></label>
        <div class="study-symbol-results" data-part="symbol-results" aria-live="polite"></div>
      </form>
      <div data-part="rich-toolbar" class="study-format-toolbar" role="group" aria-label="文本格式">
        <div class="study-format-group">
          <button type="button" data-command="undo" aria-label="撤销" title="撤销">↶</button>
          <button type="button" data-command="redo" aria-label="重做" title="重做">↷</button>
        </div>
        <div class="study-format-group">
          <select data-part="heading-select" aria-label="段落样式">
            <option value="0">正文</option>
            <option value="1">一级标题</option>
            <option value="2">二级标题</option>
            <option value="3">三级标题</option>
          </select>
          <button type="button" data-command="bold" aria-label="加粗" title="加粗"><strong>B</strong></button>
          <button type="button" data-command="italic" aria-label="斜体" title="斜体"><em>I</em></button>
          <button type="button" data-command="list" aria-label="项目列表" title="项目列表">☷</button>
          <button type="button" data-command="code" class="study-code-button" aria-label="代码块" title="代码块">&lt;/&gt;</button>
        </div>
      </div>
      <details class="study-note-outline" data-part="outline" hidden>
        <summary>目录</summary>
        <nav aria-label="笔记目录"><ul></ul></nav>
      </details>
      <div class="study-rich-editor" data-part="visual"></div>
      <textarea class="study-source-editor" data-part="source" aria-label="Markdown 源码" placeholder="输入 Markdown…" spellcheck="false" hidden></textarea>
      <section class="study-format-preview" data-part="format-preview-pane" aria-label="正文整理预览" hidden>
        <div class="study-preview-toolbar">
          <div class="study-view-switch" role="group" aria-label="预览视图">
            <button type="button" data-preview-mode="before">原文</button>
            <button type="button" data-preview-mode="after">整理后</button>
            <button type="button" data-preview-mode="source">源码差异</button>
          </div>
          <div class="study-preview-navigation" role="group" aria-label="改动导航" data-preview-navigation>
            <button type="button" data-preview-previous aria-label="上一处改动" title="上一处改动">↑</button>
            <span role="status" data-preview-position></span>
            <button type="button" data-preview-next aria-label="下一处改动" title="下一处改动">↓</button>
          </div>
          <button type="button" class="study-close-preview" data-part="close-preview">收起预览</button>
          <div data-part="preview-verdict"></div>
        </div>
        <p class="study-preview-same-layout" data-preview-same-layout hidden>正文版式相同，可查看「源码差异」。</p>
        <div class="milkdown">
          <div class="ProseMirror study-preview-document" data-preview-content="before" hidden></div>
          <div class="ProseMirror study-preview-document" data-preview-content="after" hidden></div>
        </div>
        <pre class="study-format-diff" data-preview-content="source" role="region" aria-label="Markdown 源码差异" tabindex="0" hidden></pre>
      </section>
    </section>
    <aside class="study-assistant-panel" aria-label="写作助手">
      <header class="study-assistant-header">
        <span class="study-assistant-mark" aria-hidden="true">✦</span>
        <div><h2>写作助手</h2><p data-part="provider"></p></div>
      </header>
      <div class="study-completion-control">
        <label class="study-completion-toggle">
          <strong>行内补全</strong>
          <input type="checkbox" data-part="completion" role="switch" checked>
          <span class="study-switch-track" aria-hidden="true"></span>
        </label>
        <p data-part="completion-hint"></p>
        <p><kbd>Tab</kbd> 采纳 <kbd>Esc</kbd> 忽略</p>
      </div>
      <div class="study-actions">
        <button type="button" class="study-action" data-part="preceding" aria-label="前序文本检查" aria-expanded="false">
          <span class="study-action-icon" aria-hidden="true">≡</span>
          <span><strong>前序文本检查</strong><small data-part="preceding-hint"></small></span>
          <span class="study-action-arrow" aria-hidden="true">›</span>
        </button>
        <button type="button" class="study-action" data-part="organize" aria-label="全文格式整理" aria-expanded="false">
          <span class="study-action-icon" aria-hidden="true">▤</span>
          <span><strong>全文格式整理</strong><small>划分章节、整理标题和列表</small></span>
          <span class="study-action-arrow" aria-hidden="true">›</span>
        </button>
        <button type="button" class="study-action" data-part="diagram" aria-expanded="false">
          <span class="study-action-icon study-flow-icon" aria-hidden="true">↳</span>
          <span><strong>生成流程图</strong><small>将流程描述转成 Mermaid</small></span>
          <span class="study-action-arrow" aria-hidden="true">›</span>
        </button>
      </div>
      <section class="study-action-form study-preceding-review" data-part="preceding-review" aria-label="前序文本检查" hidden>
        <p class="study-preceding-empty" data-part="preceding-empty"></p>
        <ul class="study-preceding-list" data-part="preceding-list"></ul>
        <div class="study-form-buttons study-preceding-buttons">
          <button type="button" class="study-plain-button" data-part="format">整理标题、列表和代码块</button>
          <button type="button" class="study-plain-button" data-part="close-preceding" title="Esc 返回编辑">返回</button>
        </div>
      </section>
      <form class="study-action-form" data-part="diagram-form" hidden>
        <label>流程描述<textarea data-part="description" rows="5" placeholder="例如：先读取题目，再尝试独立解答，最后检查结果。"></textarea></label>
        <div class="study-form-buttons">
          <button type="button" class="study-plain-button" data-part="close-diagram">取消</button>
          <button type="submit" class="study-primary-button" data-part="generate">生成并插入</button>
        </div>
      </form>
      <form class="study-action-form study-organize-form" data-part="organize-form" aria-label="全文格式整理选项" hidden>
        <p data-part="organize-description"></p>
        <label class="study-organize-thinking">
          <input type="checkbox" data-part="organize-thinking">本次启用模型思考
        </label>
        <div class="study-form-buttons">
          <button type="button" class="study-plain-button" data-part="close-organize">关闭</button>
          <button type="submit" class="study-primary-button" data-part="organize-submit">生成整理预览</button>
        </div>
      </form>
      <div class="study-action-form" data-part="format-review" hidden>
        <div class="study-format-review-heading"><strong>整理预览</strong><span data-part="format-scope"></span></div>
        <div class="study-format-review-actions" data-part="sidebar-verdict">
          <button type="button" class="study-expand-preview" data-part="expand-preview" aria-expanded="false">展开预览</button>
          <div class="study-form-buttons" data-part="format-verdict">
            <button type="button" class="study-plain-button" data-part="discard-format">放弃整理</button>
            <button type="button" class="study-primary-button" data-part="apply-format">应用整理</button>
          </div>
        </div>
      </div>
      <div class="study-action-form" data-part="diagram-ready" hidden>
        <div class="study-form-buttons">
          <button type="button" class="study-plain-button" data-part="discard-diagram">取消</button>
          <button type="button" class="study-primary-button" data-part="insert-diagram">插入生成的流程图</button>
        </div>
      </div>
      <p class="study-assistant-tip">在正文输入「以下是流程图例：」并回车，可根据前文画图。</p>
      <p class="study-assistant-message" data-part="status" role="status" aria-live="polite" hidden></p>
    </aside>
  </div>
`

export async function mountStudyMarkdownEditor(
  root: HTMLElement,
  {
    markdown = '', mermaidFolds = [], assistant = createLocalMarkdownAssistant(), onChange,
    onMermaidFoldChange, observeActivity, mode = 'standalone', enableFormulaShortcuts = true,
    enableProseCompletion, enableAutoReview, popupContainer, externalReferences,
    onSelectExternalReference, highlights = [], onHighlightClick, onFinishExpression, onBlur,
  }: StudyMarkdownEditorOptions = {},
): Promise<StudyMarkdownEditor> {
  const editorMode: EditorMode = mode
  const formulaShortcutsEnabled = enableFormulaShortcuts
  const proseCompletionEnabled = editorMode === 'exam' ? false : (enableProseCompletion ?? (editorMode === 'standalone'))
  const autoReviewEnabled = editorMode === 'exam' ? false : (enableAutoReview ?? (editorMode === 'standalone'))
  const createExamGuardAssistant = (): MarkdownAssistant => ({
    label: '本地规则',
    source: 'local',
    async complete() { return null },
    format: formatMarkdown,
    async diagram() { return null },
  })
  let activeAssistant = editorMode === 'exam' ? createExamGuardAssistant() : assistant

  root.innerHTML = layout
  const workspace = root.querySelector<HTMLElement>('.study-editor-workspace')!
  workspace.dataset.mode = editorMode
  const assistantPanel = root.querySelector<HTMLElement>('.study-assistant-panel')!
  const part = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-part="${name}"]`)!
  const visual = part('visual')
  const source = part<HTMLTextAreaElement>('source')
  const visualTab = part('visual-tab')
  const sourceTab = part('source-tab')
  const documentControls = part('document-controls')
  const compactFormatButton = part<HTMLButtonElement>('compact-format')
  const symbolButton = part<HTMLButtonElement>('symbols')
  symbolButton.hidden = !formulaShortcutsEnabled
  compactFormatButton.hidden = editorMode !== 'card'
  const symbolPicker = part<HTMLFormElement>('symbol-picker')
  const symbolQuery = part<HTMLInputElement>('symbol-query')
  const symbolResults = part('symbol-results')
  const completion = part<HTMLInputElement>('completion')
  const toolbar = part('rich-toolbar')
  const heading = part<HTMLSelectElement>('heading-select')
  const precedingButton = part<HTMLButtonElement>('preceding')
  const precedingHint = part('preceding-hint')
  const precedingPanel = part('preceding-review')
  const precedingEmpty = part('preceding-empty')
  const precedingList = part('preceding-list')
  const formatButton = part<HTMLButtonElement>('format')
  const organizeButton = part<HTMLButtonElement>('organize')
  const organizeForm = part<HTMLFormElement>('organize-form')
  const organizeThinking = part<HTMLInputElement>('organize-thinking')
  const organizeSubmit = part<HTMLButtonElement>('organize-submit')
  const closeOrganize = part<HTMLButtonElement>('close-organize')
  const diagramButton = part<HTMLButtonElement>('diagram')
  const diagramForm = part<HTMLFormElement>('diagram-form')
  const description = part<HTMLTextAreaElement>('description')
  const generateButton = part<HTMLButtonElement>('generate')
  const formatReview = part('format-review')
  const formatScope = part('format-scope')
  const formatPane = part('format-preview-pane')
  const formatVerdict = part('format-verdict')
  const sidebarVerdict = part('sidebar-verdict')
  const previewVerdict = part('preview-verdict')
  const expandPreview = part<HTMLButtonElement>('expand-preview')
  const diagramReady = part('diagram-ready')
  const status = part('status')
  const events = new AbortController()
  const eventOptions = { signal: events.signal }
  const formatPreview = createFormatPreview(formatPane, eventOptions)

  let sourceMode = false
  let lastPublished = markdown
  let pending: AbortController | undefined
  let organizing: AbortController | undefined
  let proposal: (FormatProposal & { originalMarkdown: string }) | undefined
  let editingScroll: { element: Element; left: number; top: number }[] = []
  let generated: string | undefined
  let symbolChoices: MathChoice[] = []
  let displayedSuggestions: PrecedingSuggestion[] = []
  let reviewProgress: 'idle' | 'checking' | 'error' = 'idle'
  let applyingModelSuggestion = false
  const portalContainer = popupContainer ?? root
  const mathCompletion = createMathCompletion(visual, () => !sourceMode && formulaShortcutsEnabled, portalContainer)
  const references = createNoteReferences(visual, () => !sourceMode, {
    popupContainer: portalContainer,
    externalReferences,
    onSelectExternalReference,
  })
  const mermaidFold = createMermaidFold(part<HTMLButtonElement>('collapse-diagrams'), () => !sourceMode, () => onMermaidFoldChange?.())
  const outline = createNoteOutline(part<HTMLDetailsElement>('outline'), () => editorMode === 'standalone' && !sourceMode && formatPane.hidden, eventOptions)
  const inputMenuActive = (editorView: EditorView) => references.active() || mathCompletion.active(editorView)

  function isReviewTarget(target: EventTarget | null) {
    return editorMode === 'standalone' && !precedingPanel.hidden && target instanceof Node
      && (precedingPanel.contains(target) || precedingButton.contains(target))
  }

  const modelReview = createModelReview({
    assistant: () => activeAssistant,
    enabled: (editorView) => autoReviewEnabled && !sourceMode && !inputMenuActive(editorView),
    focused: (editorView) => editorView.hasFocus() || isReviewTarget(editorView.dom.ownerDocument.activeElement),
    onProgress(editorView, progress) {
      if (reviewProgress === progress) return
      reviewProgress = progress
      refreshPreceding(editorView.state)
    },
    observeActivity,
  })

  function showAssistant() {
    if (editorMode !== 'standalone') return
    part('provider').textContent = activeAssistant.label
    part('completion-hint').textContent = activeAssistant.label === '本地规则' ? '试写「例如」「分数：」或「积分：」' : '停顿时显示建议，也可按 Alt + Enter'
  }
  showAssistant()

  function notify(message: string, error = false) {
    status.textContent = message
    status.hidden = !message
    status.classList.toggle('study-error', error)
  }

  const crepe = new CrepeBuilder({ root: visual, defaultValue: markdown })
    .addFeature(cursor)
    .addFeature(listItem)
    .addFeature(linkTooltip)
    .addFeature(blockEdit, {
      textGroup: {
        label: '文本', text: { label: '正文' },
        h1: { label: '一级标题' }, h2: { label: '二级标题' }, h3: { label: '三级标题' },
        h4: { label: '四级标题' }, h5: { label: '五级标题' }, h6: { label: '六级标题' },
        quote: { label: '引用' }, divider: { label: '分隔线' },
      },
      listGroup: {
        label: '列表', bulletList: { label: '项目列表' }, orderedList: { label: '有序列表' }, taskList: { label: '待办列表' },
      },
      advancedGroup: { label: '插入', codeBlock: { label: '代码块' }, table: { label: '表格' }, math: { label: '块公式' } },
    })
    .addFeature(placeholder, { text: '开始写笔记，或输入 / 插入格式…', mode: 'doc' })
    .addFeature(selectionToolbar, {
      buildToolbar(builder) {
        builder.getGroup('function').addItem('study-reference', {
          icon: '@',
          label: '插入引用',
          active: () => false,
          onRun: (ctx) => references.openFromToolbar(ctx.get(editorViewCtx)),
        })
      },
    })
    .addFeature(codeMirror, {
      languages,
      renderPreview: mermaidCodePreview,
      previewOnlyByDefault: true,
      previewToggleText: (previewOnly: boolean) => previewOnly ? '查看代码' : '隐藏代码',
      searchPlaceholder: '搜索语言',
      noResultText: '没有匹配语言',
      copyText: '复制代码',
      previewLabel: '预览',
    })
    .addFeature(table)
    .addFeature(latex)

  crepe.editor.config((ctx) => {
    ctx.update(editorViewOptionsCtx, (previous) => ({
      ...previous,
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': '可视笔记', spellcheck: 'false' },
    }))
    ctx.update(remarkStringifyOptionsCtx, (previous) => ({ ...previous, bullet: '-' as const, fence: '`' as const }))
  }).use(referenceMarkdown).use(referenceBoundary).use(referenceLink).use(references.plugin)
    .use(mermaidFold.plugin).use(outline.plugin).use(mathCompletion.plugin)
    .use(highlightsPlugin(highlights, onHighlightClick))
    .use(precedingReview(refreshPreceding, (editorView) => {
    if (applyingModelSuggestion || !autoReviewEnabled) modelReview.cancel(editorView)
    else modelReview.schedule(editorView)
  })).use(inlineAssistant({
    assistant: () => activeAssistant,
    formulaShortcutsEnabled: () => !sourceMode && formulaShortcutsEnabled,
    proseCompletionEnabled: () => !sourceMode && proseCompletionEnabled && (editorMode !== 'standalone' || completion.checked),
    diagramCueEnabled: () => editorMode !== 'exam',
    inputMenuActive,
    openPrecedingReview: () => editorMode === 'standalone' && openPreceding(true),
    isReviewTarget,
    observeActivity,
    onDiagramCue: (text) => { if (editorMode !== 'exam') void generateDiagram(text, true) },
    onCompletionError: () => notify('补全暂时失败，可以继续编辑。', true),
  }))

  function publish(value: string) {
    if (value === lastPublished) return
    lastPublished = value
    onChange?.(value)
  }

  crepe.on((listener) => listener.markdownUpdated(() => {
    if (!sourceMode) publish(crepe.getMarkdown())
  }))
  try {
    await crepe.create()
  } catch (error) {
    await crepe.destroy()
    throw error
  }
  const view = crepe.editor.action((ctx) => ctx.get(editorViewCtx))
  restoreMermaidFolds(view, mermaidFolds)
  if (upgradeReferenceLabels(view)) publish(crepe.getMarkdown())

  function getMarkdown() {
    return sourceMode ? source.value : crepe.getMarkdown()
  }

  function replaceVisualMarkdown(value: string, resetHistory = false, folds: readonly string[] = resetHistory ? [] : getMermaidFolds(view.state)) {
    crepe.editor.action(replaceAll(value, resetHistory))
    restoreMermaidFolds(view, folds)
    upgradeReferenceLabels(view)
  }

  function setMarkdown(value: string, { resetHistory = false, mermaidFolds: folds }: { resetHistory?: boolean; mermaidFolds?: readonly string[] } = {}) {
    dismissFormat()
    references.close(view)
    mathCompletion.close()
    setSymbolPicker(false)
    closePreceding()
    if (resetHistory || !sourceMode) replaceVisualMarkdown(value, resetHistory, folds)
    if (resetHistory) resetAssistantActions()
    modelReview.reset(view)
    if (sourceMode) source.value = value
    publish(getMarkdown())
  }

  function focus() {
    if (collapseFormatPreview(true)) return
    if (sourceMode) source.focus()
    else view.focus()
  }

  function setMode(showSource: boolean) {
    const wasPreview = collapseFormatPreview()
    if (showSource === sourceMode) {
      if (wasPreview) focus()
      return
    }
    try {
      if (showSource) source.value = crepe.getMarkdown()
      else if (source.value !== crepe.getMarkdown()) replaceVisualMarkdown(source.value)
    } catch {
      notify('这段源码无法载入可视编辑，可以在这里继续修改。', true)
      return
    }
    sourceMode = showSource
    references.close(view)
    mathCompletion.close()
    modelReview.cancel(view)
    setSymbolPicker(false)
    closePreceding()
    refreshPreceding(view.state)
    visual.hidden = showSource
    toolbar.hidden = showSource
    outline.refresh()
    mermaidFold.updateButton(view)
    source.hidden = !showSource
    sourceTab.setAttribute('aria-pressed', String(showSource))
    visualTab.setAttribute('aria-pressed', String(!showSource))
    publish(getMarkdown())
    focus()
  }

  const commands = {
    undo: callCommand(undoCommand.key),
    redo: callCommand(redoCommand.key),
    bold: callCommand(toggleStrongCommand.key),
    italic: callCommand(toggleEmphasisCommand.key),
    list: callCommand(wrapInBulletListCommand.key),
    code: callCommand(createCodeBlockCommand.key),
  }

  toolbar.querySelectorAll<HTMLButtonElement>('[data-command]').forEach((button) => {
    button.addEventListener('pointerdown', (event) => event.preventDefault(), eventOptions)
    button.addEventListener('click', () => {
      crepe.editor.action(commands[button.dataset.command as keyof typeof commands])
      focus()
    }, eventOptions)
  })
  heading.addEventListener('change', () => {
    crepe.editor.action(callCommand(wrapInHeadingCommand.key, Number(heading.value)))
    focus()
  }, eventOptions)
  crepe.on((listener) => listener.selectionUpdated((_ctx, selection) => {
    const node = selection.$from.parent
    heading.value = node.type.name === 'heading' && node.attrs.level <= 3 ? String(node.attrs.level) : '0'
  }))

  function showSymbols() {
    symbolChoices = searchMathSymbols(symbolQuery.value)
    if (symbolChoices.length === 0) {
      symbolResults.textContent = '没有匹配的数学符号。'
      return
    }
    symbolResults.replaceChildren(...symbolChoices.map((choice, index) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.symbolIndex = String(index)
      const glyph = document.createElement('span')
      glyph.className = 'study-symbol-glyph'
      glyph.setAttribute('aria-hidden', 'true')
      glyph.textContent = choice.glyph
      button.append(glyph, choice.label)
      return button
    }))
  }

  function setSymbolPicker(open: boolean) {
    symbolPicker.hidden = !open
    symbolButton.setAttribute('aria-expanded', String(open))
    if (!open) return
    symbolQuery.value = ''
    showSymbols()
    symbolQuery.focus()
  }

  function insertMathChoice({ glyph, latex }: MathChoice) {
    const text = latex ? `$${latex}$` : glyph
    if (sourceMode) {
      source.setRangeText(text, source.selectionStart, source.selectionEnd, 'end')
    } else insertVisualMath(view, { glyph, latex })
    publish(getMarkdown())
    setSymbolPicker(false)
    focus()
  }

  symbolButton.addEventListener('click', () => {
    if (symbolPicker.hidden) setSymbolPicker(true)
    else { setSymbolPicker(false); focus() }
  }, eventOptions)
  symbolQuery.addEventListener('input', showSymbols, eventOptions)
  symbolPicker.addEventListener('submit', (event) => {
    event.preventDefault()
    if (symbolChoices[0]) insertMathChoice(symbolChoices[0])
  }, eventOptions)
  symbolPicker.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    setSymbolPicker(false)
    focus()
  }, eventOptions)
  symbolPicker.addEventListener('focusout', (event) => {
    const target = event.relatedTarget
    if (target instanceof Node && target !== symbolButton && !symbolPicker.contains(target)) setSymbolPicker(false)
  }, eventOptions)
  symbolResults.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return
    const button = event.target.closest<HTMLButtonElement>('button[data-symbol-index]')
    const choice = button && symbolChoices[Number(button.dataset.symbolIndex)]
    if (choice) insertMathChoice(choice)
  }, eventOptions)

  function setDiagramForm(open: boolean) {
    diagramForm.hidden = !open
    diagramButton.setAttribute('aria-expanded', String(open))
  }

  function setOrganizeForm(open: boolean) {
    organizeForm.hidden = !open
    organizeButton.setAttribute('aria-expanded', String(open))
    if (open) {
      const model = !!activeAssistant.organize
      organizeThinking.parentElement!.hidden = !model
      organizeThinking.checked = false
      part('organize-description').textContent = model
        ? '使用当前连接的主模型阅读整篇笔记。开启思考时，实际设置取决于模型服务。'
        : '本地整理已有的章节标记、列表和代码块。'
    }
  }

  function closePreceding(returnToEditor = false) {
    if (precedingPanel.hidden) return
    if (returnToEditor) focus()
    precedingPanel.hidden = true
    precedingButton.setAttribute('aria-expanded', 'false')
    displayedSuggestions = []
    precedingList.replaceChildren()
  }

  function openPreceding(onlyIfPending = false) {
    if (onlyIfPending && (sourceMode || !precedingSuggestions(view.state).length)) return false
    precedingPanel.hidden = false
    precedingButton.setAttribute('aria-expanded', 'true')
    refreshPreceding(view.state)
    const first = precedingList.querySelector('button') ?? formatButton
    first.focus()
    if (!onlyIfPending) modelReview.schedule(view, true)
    return true
  }

  function suggestedFormula(state: EditorState, item: FormulaSuggestion) {
    const { parent, parentOffset } = state.doc.resolve(item.from)
    return state.schema.nodes.math_inline.create({ value: item.latex }, null, parent.childAfter(parentOffset).node?.marks)
  }

  function mermaidBlock(state: EditorState, code: string) {
    return state.schema.nodes.code_block.create({ language: 'mermaid' }, state.schema.text(code))
  }

  function resolvePrecedingSuggestion(item: PrecedingSuggestion, index: number, accept: boolean) {
    const { state } = view
    if (!precedingSuggestions(state).some((current) => samePrecedingSuggestion(current, item))) {
      refreshPreceding(state)
      notify('原文已有改动，建议已刷新。')
      return
    }
    if (accept) {
      const tr = closeHistory(state.tr)
      if (item.kind === 'emphasis') tr.addMark(item.from, item.to, state.schema.marks.strong.create())
      else if (item.kind === 'diagram') tr.insert(item.to, mermaidBlock(state, item.code))
      else tr.replaceWith(item.from, item.to, suggestedFormula(state, item))
      const ghost = suggestionKey.getState(state)
      if (ghost && tr.selection.empty && tr.mapping.map(ghost.position) === tr.selection.from) {
        tr.setMeta(suggestionKey, { ...ghost, position: tr.selection.from })
      }
      applyingModelSuggestion = item.source === 'model'
      try {
        view.dispatch(tr)
        view.dispatch(closeHistory(view.state.tr))
      } finally {
        applyingModelSuggestion = false
      }
    } else view.dispatch(state.tr.setMeta(precedingReviewKey, { type: 'ignore', item } satisfies PrecedingReviewUpdate))

    const next = precedingList.querySelectorAll<HTMLButtonElement>('.study-primary-button')
    if (next.length) next[Math.min(index, next.length - 1)].focus()
    else closePreceding(true)
  }

  function refreshPreceding(state: EditorState) {
    const items = sourceMode ? [] : precedingSuggestions(state, formulaShortcutsEnabled)
    precedingHint.textContent = items.length ? `上文有 ${items.length} 处建议 · Alt+Enter`
      : reviewProgress === 'checking' ? '正在检查上文…' : '查看公式、强调和流程图建议'
    if (precedingPanel.hidden) return
    precedingEmpty.hidden = items.length > 0
    precedingEmpty.textContent = sourceMode ? '在可视编辑中查看上文建议。'
      : reviewProgress === 'checking' ? '正在检查光标附近的段落…'
      : reviewProgress === 'error' ? '检查暂时失败，重新打开可重试。'
      : '光标前暂无建议。'
    if (items.length === displayedSuggestions.length && items.every((item, index) => {
      const previous = displayedSuggestions[index]
      return samePrecedingSuggestion(item, previous) && item.context === previous.context && item.source === previous.source
    })) return

    const active = precedingList.ownerDocument.activeElement?.closest<HTMLButtonElement>('button[data-review-choice]')
    const oldIndex = active ? Array.from(precedingList.children).indexOf(active.closest('li')!) : -1
    const focusedItem = displayedSuggestions[oldIndex]
    displayedSuggestions = items
    const serializer = DOMSerializer.fromSchema(state.schema)
    precedingList.replaceChildren(...items.map((item, index) => {
      const row = document.createElement('li')
      const line = document.createElement('div')
      line.className = 'study-preceding-comparison'
      const isLatexRepair = item.kind === 'latex'
      if (isLatexRepair || item.kind === 'equation' || item.kind === 'diagram' || item.text.length > 28) line.classList.add('study-preceding-stacked')
      const original = document.createElement('code')
      original.textContent = item.text
      const arrow = document.createElement('span')
      arrow.textContent = '→'
      arrow.setAttribute('aria-hidden', 'true')
      line.append(original, arrow)
      if (item.kind === 'emphasis') {
        const emphasis = document.createElement('strong')
        emphasis.textContent = item.text
        line.append(emphasis)
      } else if (item.kind === 'diagram') {
        const diagram = document.createElement('div')
        diagram.className = 'study-preceding-graphic'
        diagram.setAttribute('role', 'img')
        diagram.setAttribute('aria-label', '建议的流程图')
        diagram.innerHTML = item.svg
        line.append(diagram)
      } else line.append(serializer.serializeNode(suggestedFormula(state, item)))
      const context = document.createElement('p')
      context.textContent = isLatexRepair && !item.source ? `疑似多余反斜杠 · ${item.context}` : item.context
      const actions = document.createElement('div')
      actions.className = 'study-form-buttons'
      for (const [label, accept] of [['采纳', true], ['忽略', false]] as const) {
        const button = document.createElement('button')
        button.type = 'button'
        button.dataset.reviewChoice = accept ? 'accept' : 'ignore'
        button.className = accept ? 'study-primary-button' : 'study-plain-button'
        button.textContent = label
        const action = isLatexRepair ? '公式修复' : item.kind === 'equation' ? '合并公式'
          : item.kind === 'emphasis' ? '重点强调' : item.kind === 'diagram' ? '流程图' : item.text
        button.setAttribute('aria-label', `${label} ${action}`)
        button.addEventListener('click', () => resolvePrecedingSuggestion(item, index, accept))
        actions.append(button)
      }
      row.append(line, context, actions)
      return row
    }))
    if (focusedItem) {
      const match = items.findIndex((item) => samePrecedingTarget(item, focusedItem))
      const row = precedingList.children[match < 0 ? Math.min(oldIndex, items.length - 1) : match]
      const refocus = row?.querySelector<HTMLButtonElement>(`button[data-review-choice="${active?.dataset.reviewChoice}"]`)
      ;(refocus ?? formatButton).focus()
    }
  }

  function dismissFormat() {
    collapseFormatPreview()
    proposal = undefined
    formatReview.hidden = true
  }

  function previewFormat(proposed: FormatProposal, original: string, scope: string) {
    proposal = { ...proposed, originalMarkdown: original }
    formatScope.textContent = scope
    formatReview.hidden = false
  }

  function formatIsCurrent(proposed: FormatProposal) {
    return proposed.before === getMarkdown() && (proposed.wholeDocument
      || (proposed.sourceMode === sourceMode && (!proposed.doc || proposed.doc === view.state.doc)))
  }

  function formatDocuments({ before, after, range }: FormatProposal) {
    const parse = crepe.editor.action((ctx) => ctx.get(parserCtx))
    const original = sourceMode ? parse(before) : view.state.doc
    const markdown = range && sourceMode ? before.slice(0, range.from) + after + before.slice(range.to) : after
    const parsed = parse(markdown)
    if (!original || !parsed) throw new Error('整理结果无法载入')
    const result = range && !sourceMode
      ? view.state.tr.replaceWith(range.from, range.to, parsed.content).doc : parsed
    const hasReferences = before.includes('study-ref-') || after.includes('study-ref-')
    if (hasReferences && !preservesReferences(original, result)) throw new Error('这次整理改动了引用的出处，原文已保留。')
    return { before: original, after: result, replacement: parsed.content }
  }

  function openFormatPreview() {
    if (!proposal || !formatPane.hidden) return
    if (!formatIsCurrent(proposal)) {
      dismissFormat()
      notify('笔记已有新编辑，请重新整理。')
      return
    }
    try {
      const documents = formatDocuments(proposal)
      const renderCode = crepe.editor.action((ctx) => ctx.get(codeBlockConfig.key).renderPreview)
      const scrollTargets = new Set<Element>()
      if (root.ownerDocument.scrollingElement) scrollTargets.add(root.ownerDocument.scrollingElement)
      for (let parent = formatPane.parentElement; parent; parent = parent.parentElement) scrollTargets.add(parent)
      editingScroll = Array.from(scrollTargets, (element) => ({ element, left: element.scrollLeft, top: element.scrollTop }))
      references.close(view)
      mathCompletion.close()
      modelReview.cancel(view)
      setSymbolPicker(false)
      documentControls.hidden = visual.hidden = source.hidden = toolbar.hidden = true
      expandPreview.hidden = true
      expandPreview.setAttribute('aria-expanded', 'true')
      previewVerdict.append(formatVerdict)
      formatPreview.open({
        before: documents.before, after: documents.after, renderCode,
        originalMarkdown: proposal.originalMarkdown, formattedMarkdown: proposal.after,
        mermaidFolds: getMermaidFolds(view.state),
      })
      outline.refresh()
    } catch (error) {
      collapseFormatPreview(true)
      notify(error instanceof Error ? error.message : '整理结果无法载入预览，请重试。', true)
    }
  }

  function collapseFormatPreview(returnToEditing = false) {
    if (formatPane.hidden) return false
    formatPreview.close()
    documentControls.hidden = false
    visual.hidden = toolbar.hidden = sourceMode
    source.hidden = !sourceMode
    outline.refresh()
    expandPreview.hidden = false
    expandPreview.setAttribute('aria-expanded', 'false')
    sidebarVerdict.append(formatVerdict)
    if (returnToEditing) {
      if (sourceMode) source.focus({ preventScroll: true })
      else view.focus()
    }
    for (const { element, left, top } of editingScroll) element.scrollTo({ left, top, behavior: 'instant' })
    editingScroll = []
    return true
  }

  function dismissDiagram() {
    generated = undefined
    diagramReady.hidden = true
  }

  function startOperation(message: string) {
    pending?.abort()
    pending = new AbortController()
    dismissFormat()
    dismissDiagram()
    formatButton.disabled = true
    organizeButton.disabled = true
    organizeSubmit.disabled = true
    diagramButton.disabled = true
    generateButton.disabled = true
    notify(message)
    return pending
  }

  function finishOperation(controller: AbortController) {
    if (pending !== controller) return
    pending = undefined
    if (organizing === controller) {
      organizing = undefined
      organizeForm.removeAttribute('aria-busy')
      organizeThinking.disabled = false
      closeOrganize.textContent = '关闭'
    }
    formatButton.disabled = false
    organizeButton.disabled = false
    organizeSubmit.disabled = false
    diagramButton.disabled = false
    generateButton.disabled = false
  }

  function resetAssistantActions() {
    if (pending) {
      pending.abort()
      finishOperation(pending)
    }
    dismissFormat()
    dismissDiagram()
    closePreceding()
    setDiagramForm(false)
    setOrganizeForm(false)
    notify('')
  }

  function formatRange(): FormatRange | null | undefined {
    if (sourceMode) {
      const { selectionStart, selectionEnd } = source
      if (selectionStart === selectionEnd) return
      const tree = crepe.editor.action((ctx) => ctx.get(remarkCtx).parse(source.value))
      let start: number | undefined
      let end: number | undefined
      for (const block of tree.children) {
        const from = block.position?.start.offset
        const to = block.position?.end.offset
        if (from === undefined || to === undefined || to <= selectionStart || from >= selectionEnd) continue
        start ??= from
        end = to
      }
      return start !== undefined && end !== undefined ? { from: start, to: end } : null
    }

    const { selection } = view.state
    if (selection.empty) return
    const { $from, $to } = selection
    const from = $from.depth ? $from.before(1) : $from.pos
    let to = $to.pos
    if ($to.depth) {
      const firstPosition = $to.start(1) + Selection.atStart($to.node(1)).from
      to = $to.pos === firstPosition ? $to.before(1) : $to.after(1)
    }
    return from < to ? { from, to } : null
  }

  async function proposeFormat(autoOpenPreview = false) {
    if (editorMode === 'exam') return
    const before = getMarkdown()
    if (!before.trim()) {
      notify('写一些内容后再整理格式。')
      return
    }
    const initialSourceMode = sourceMode
    const doc = sourceMode ? undefined : view.state.doc
    setDiagramForm(false)
    setOrganizeForm(false)
    const controller = startOperation('正在整理格式…')
    const activity = observeActivity?.({ action: 'format', source: activeAssistant.source ?? 'host' })
    try {
      const range = formatRange()
      if (range === null) {
        activity?.finish('empty', '选区没有可整理内容')
        notify('选区里没有可整理的内容。')
        return
      }
      let original = before
      if (range) {
        original = doc
          ? crepe.editor.action((ctx) => ctx.get(serializerCtx)(doc.copy(doc.content.cut(range.from, range.to))))
          : before.slice(range.from, range.to)
      }
      let after = await activeAssistant.format(original, controller.signal, activity?.receive)
      if (controller.signal.aborted) {
        activity?.finish('cancelled')
        return
      }
      if (after.trimEnd() === original.trimEnd()) {
        activity?.finish('empty', '格式无需更改')
        notify('当前 Markdown 格式已整理。')
        return
      }
      if (!after.trim()) throw new Error('整理结果为空。')
      if (range && initialSourceMode) after = after.replace(/(?:\r\n|\n|\r)+$/, '')
      previewFormat({ before, after, range, doc, sourceMode: initialSourceMode }, original, range ? '选中块' : '整篇笔记')
      if (autoOpenPreview) openFormatPreview()
      notify('')
      activity?.finish('success', '整理预览待确认')
    } catch {
      activity?.finish(controller.signal.aborted ? 'cancelled' : 'error')
      if (!controller.signal.aborted) notify('整理失败，可以重试。', true)
    } finally {
      finishOperation(controller)
    }
  }

  async function proposeOrganization() {
    if (editorMode === 'exam' || pending) return
    const before = getMarkdown()
    if (!before.trim()) {
      notify('写一些内容后再整理全文。')
      return
    }
    const limitMessage = '单次全文整理支持最多 ' + documentFormatLimit.toLocaleString('zh-CN')
      + ' 字符和 ' + documentFormatBlockLimit + ' 个 Markdown 块。'
    if (before.length > documentFormatLimit) {
      notify(limitMessage, true)
      return
    }

    const thinking = organizeThinking.checked
    const currentAssistant = activeAssistant
    const controller = startOperation('正在整理全文，可以继续编辑。')
    organizing = controller
    organizeForm.setAttribute('aria-busy', 'true')
    organizeThinking.disabled = true
    closeOrganize.textContent = '取消整理'
    const activity = observeActivity?.({ action: 'organize', source: currentAssistant.organize ? currentAssistant.source ?? 'host' : 'local' })
    try {
      const parser = crepe.editor.action((ctx) => ctx.get(remarkCtx))
      const original = parser.parse(before)
      const normalized = await formatMarkdown(before)
      controller.signal.throwIfAborted()
      const normalizedTree = parser.parse(normalized)
      const canNormalize = keepsMarkdownContent(original, normalizedTree)
      const base = canNormalize ? normalized : before
      const baseTree = canNormalize ? normalizedTree : original
      const plan = prepareDocumentFormat(base, baseTree, thinking)
      if (!isDocumentFormatRequest({ ...plan.request })) throw new Error(limitMessage)
      const changes = currentAssistant.organize
        ? await currentAssistant.organize(plan.request, controller.signal, activity?.receive)
        : plan.localEdits()
      controller.signal.throwIfAborted()
      if (before !== getMarkdown()) {
        activity?.finish('cancelled', '笔记已有新编辑')
        notify('整理期间笔记有新改动。可重新生成预览。')
        return
      }
      const after = plan.apply(changes)
      if (!keepsMarkdownContent(original, parser.parse(after))) throw new Error('这次整理会改变原有公式、代码或链接，可以重试。')
      if (after.trimEnd() === before.trimEnd()) {
        activity?.finish('empty', '全文无需调整')
        notify('没有需要调整的格式或章节。')
        return
      }
      const focusPreview = organizeForm.contains(root.ownerDocument.activeElement)
      setOrganizeForm(false)
      previewFormat({ before, after, sourceMode, wholeDocument: true }, before,
        changes.length ? '全文 · ' + changes.length + ' 处章节调整' : '整篇笔记')
      notify('')
      if (focusPreview) expandPreview.focus({ preventScroll: true })
      activity?.finish('success', '全文整理预览待确认')
    } catch (error) {
      const cancelled = controller.signal.aborted
      activity?.finish(cancelled ? 'cancelled' : 'error')
      if (!cancelled) notify(error instanceof Error ? error.message : '全文整理失败，可以重试。', true)
    } finally {
      finishOperation(controller)
    }
  }

  function diagramContext() {
    if (sourceMode) return (source.value.slice(source.selectionStart, source.selectionEnd) || source.value.slice(0, source.selectionEnd || undefined)).slice(-4500)
    const { doc, selection } = view.state
    if (!selection.empty) return doc.textBetween(selection.from, selection.to, '\n', '\n').slice(-4500)
    const { $from } = selection
    if (!$from.depth) return earlierText(doc, $from.pos)
    const block = $from.node(1)
    const text = block.textBetween(0, block.content.size, '\n', '\n').trim()
    return text && !block.type.spec.code && block.type.name !== 'heading' ? text : earlierText(doc, $from.before(1))
  }

  function insertDiagram(code: string, restoreFocus = true) {
    if (sourceMode) {
      const prefix = source.value && !source.value.endsWith('\n\n') ? (source.value.endsWith('\n') ? '\n' : '\n\n') : ''
      source.setRangeText(`${prefix}${fencedCode('mermaid', code)}\n`, source.value.length, source.value.length, 'end')
      publish(source.value)
    } else {
      const { state } = view
      const { $to } = state.selection
      const to = $to.depth ? $to.after(1) : $to.pos
      const empty = $to.depth === 1 && $to.parent.type.name === 'paragraph' && !$to.parent.content.size
      const from = empty ? $to.before(1) : to
      const block = mermaidBlock(state, code)
      const paragraph = state.schema.nodes.paragraph.create()
      const tr = closeHistory(state.tr).replaceWith(from, to, [block, paragraph])
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + block.nodeSize + 1)).scrollIntoView())
      publish(getMarkdown())
    }
    setDiagramForm(false)
    dismissDiagram()
    notify('已插入 Mermaid 流程图。')
    if (restoreFocus) focus()
  }

  async function generateDiagram(text: string, automatic = false) {
    if (editorMode === 'exam' || organizing) return
    setOrganizeForm(false)
    if (!text.trim()) {
      setDiagramForm(true)
      notify('写出至少两个步骤，再生成流程图。')
      description.focus()
      return
    }
    const initialMode = sourceMode
    const before = getMarkdown()
    const selection = view.state.selection
    const controller = startOperation('正在生成流程图…')
    const activity = observeActivity?.({ action: 'diagram', source: activeAssistant.source ?? 'host' })
    try {
      const result = await activeAssistant.diagram(text.trim(), controller.signal, activity?.receive)
      if (controller.signal.aborted) {
        activity?.finish('cancelled')
        return
      }
      if (!result) {
        activity?.finish('empty', '未生成流程图')
        setDiagramForm(true)
        description.value = text
        notify('请补充步骤顺序，或用「如果…否则…」写清分支。')
        return
      }
      const code = await validateFlowchart(result)
      if (controller.signal.aborted) {
        activity?.finish('cancelled')
        return
      }
      if (initialMode !== sourceMode || before !== getMarkdown() || (!sourceMode && !view.state.selection.eq(selection))) {
        generated = code
        setDiagramForm(false)
        diagramReady.hidden = false
        notify(sourceMode ? '流程图已生成。可以插入到笔记末尾。' : '流程图已生成。可以插入到当前编辑位置。')
        activity?.finish('success', '流程图待插入')
      } else {
        insertDiagram(code, !automatic || view.hasFocus())
        activity?.finish('success', '已插入流程图')
      }
    } catch (error) {
      activity?.finish(controller.signal.aborted ? 'cancelled' : 'error')
      if (!controller.signal.aborted) {
        setDiagramForm(true)
        if (automatic) description.value = text
        notify(error instanceof Error ? error.message : '生成失败，可以重试。', true)
      }
    } finally {
      finishOperation(controller)
    }
  }

  visualTab.addEventListener('click', () => setMode(false), eventOptions)
  sourceTab.addEventListener('click', () => setMode(true), eventOptions)
  source.addEventListener('input', () => publish(source.value), eventOptions)
  visual.addEventListener('compositionstart', () => modelReview.cancel(view), eventOptions)
  visual.addEventListener('compositionend', () => modelReview.schedule(view), eventOptions)
  completion.addEventListener('change', () => view.dispatch(view.state.tr.setMeta(suggestionKey, null)), eventOptions)
  precedingButton.addEventListener('pointerdown', (event) => event.preventDefault(), eventOptions)
  precedingButton.addEventListener('click', () => {
    if (precedingPanel.hidden) openPreceding()
    else closePreceding(true)
  }, eventOptions)
  part('close-preceding').addEventListener('click', () => closePreceding(true), eventOptions)
  precedingPanel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    closePreceding(true)
  }, eventOptions)
  compactFormatButton.addEventListener('click', () => { void proposeFormat(true) }, eventOptions)
  formatButton.addEventListener('click', () => { void proposeFormat() }, eventOptions)
  if (onFinishExpression) {
    root.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Enter' && event.shiftKey && (event.ctrlKey || event.metaKey) && !event.altKey) {
        event.preventDefault()
        event.stopPropagation()
        onFinishExpression(getMarkdown())
      }
    }, { ...eventOptions, capture: true })
  }
  if (onBlur) {
    const isInsideEditorOrPopup = (target: EventTarget | null) =>
      target instanceof Node && (root.contains(target) || references.contains(target) || mathCompletion.contains(target))
    root.addEventListener('focusout', (event) => {
      if (!isInsideEditorOrPopup(event.relatedTarget) && !mathCompletion.isEditing()) {
        onBlur(getMarkdown())
      }
    }, eventOptions)
  }
  organizeButton.addEventListener('click', () => {
    if (!organizeForm.hidden) {
      setOrganizeForm(false)
      return
    }
    setDiagramForm(false)
    closePreceding()
    dismissFormat()
    dismissDiagram()
    setOrganizeForm(true)
    organizeSubmit.focus()
  }, eventOptions)
  organizeForm.addEventListener('submit', (event) => {
    event.preventDefault()
    void proposeOrganization()
  }, eventOptions)
  closeOrganize.addEventListener('click', () => {
    if (organizing) {
      organizing.abort()
      finishOperation(organizing)
      notify('已取消全文整理。')
    }
    setOrganizeForm(false)
    organizeButton.focus()
  }, eventOptions)
  organizeForm.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    closeOrganize.click()
  }, eventOptions)
  expandPreview.addEventListener('click', openFormatPreview, eventOptions)
  part('close-preview').addEventListener('click', () => collapseFormatPreview(true), eventOptions)
  formatPane.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    collapseFormatPreview(true)
  }, eventOptions)
  part('discard-format').addEventListener('click', () => {
    dismissFormat()
    focus()
  }, eventOptions)
  part('apply-format').addEventListener('click', () => {
    if (!proposal) return
    const { after, range, wholeDocument } = proposal
    if (!formatIsCurrent(proposal)) {
      dismissFormat()
      notify('笔记已有新编辑，请重新整理。')
      return
    }
    try {
      const documents = formatDocuments(proposal)
      collapseFormatPreview()
      if (wholeDocument && !sourceMode) {
        const { state } = view
        const folds = getMermaidFolds(state)
        const tr = closeHistory(state.tr).replaceWith(0, state.doc.content.size, documents.after.content)
        view.dispatch(tr)
        view.dispatch(closeHistory(view.state.tr))
        restoreMermaidFolds(view, folds)
        publish(getMarkdown())
      } else if (!range) setMarkdown(after)
      else if (sourceMode) {
        source.setRangeText(after, range.from, range.to, 'end')
        publish(source.value)
      } else {
        const tr = closeHistory(view.state.tr).replaceWith(range.from, range.to, documents.replacement)
        view.dispatch(tr.scrollIntoView())
        publish(getMarkdown())
      }
      dismissFormat()
      notify('已应用整理。')
      focus()
    } catch (error) {
      notify(error instanceof Error ? error.message : '整理结果无法载入，请重试。', true)
    }
  }, eventOptions)
  diagramButton.addEventListener('click', () => {
    if (!diagramForm.hidden) {
      setDiagramForm(false)
      return
    }
    dismissFormat()
    dismissDiagram()
    closePreceding()
    setOrganizeForm(false)
    description.value = diagramContext()
    setDiagramForm(true)
    description.focus()
  }, eventOptions)
  part('close-diagram').addEventListener('click', () => {
    if (pending) {
      pending.abort()
      finishOperation(pending)
      notify('')
    }
    setDiagramForm(false)
  }, eventOptions)
  diagramForm.addEventListener('submit', (event) => {
    event.preventDefault()
    void generateDiagram(description.value)
  }, eventOptions)
  part('discard-diagram').addEventListener('click', () => { dismissDiagram(); notify('') }, eventOptions)
  part('insert-diagram').addEventListener('click', () => { if (generated) insertDiagram(generated) }, eventOptions)

  if (editorMode !== 'standalone') {
    assistantPanel.remove()
  }

  return {
    getMarkdown,
    getMermaidFolds: () => getMermaidFolds(view.state),
    setMarkdown,
    setAssistant(next) {
      const resolved = editorMode === 'exam' ? createExamGuardAssistant() : next
      if (activeAssistant === resolved) return
      activeAssistant = resolved
      resetAssistantActions()
      modelReview.cancel(view)
      view.dispatch(view.state.tr.setMeta(suggestionKey, null).setMeta(precedingReviewKey, { type: 'clear-model' } satisfies PrecedingReviewUpdate))
      showAssistant()
    },
    setHighlights(next) {
      view.dispatch(view.state.tr.setMeta(highlightsKey, next))
    },
    focus,
    async destroy() {
      pending?.abort()
      modelReview.cancel()
      events.abort()
      await crepe.destroy()
      root.replaceChildren()
    },
  }
}
