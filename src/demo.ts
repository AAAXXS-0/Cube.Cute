import { fencedCode } from './assistant.ts'
import { recordActivity } from './diagnostics.ts'
import {
  checkpointDraft, clearDraftCheckpoint, makeDraftWrite, openDraftStore, rememberDraft, sameDraftContent,
  type Draft, type DraftContent, type DraftWrite,
} from './draft-store.ts'
import { mountStudyMarkdownEditor } from './editor.ts'
import { prepareModelSettings } from './model-settings.ts'
import './demo.css'

const demoMarkdown = `# 二分查找学习笔记

二分查找适用于**有序序列**。每次比较中间元素后，只保留还可能包含目标的一半。

## 查找步骤

1. 设置左右边界，取中间位置。
2. 比较中间元素和目标值。
3. 相等就返回位置，否则缩小范围并继续查找。

${fencedCode('mermaid', `flowchart LR
    A["取中间位置"] --> B{"找到目标？"}
    B -->|是| C["返回位置"]
    B -->|否| D["缩小范围"]`)}

> 左边界超过右边界时，查找结束，目标不存在。
`

const editorRoot = document.querySelector<HTMLElement>('#editor')!
const draftSelect = document.querySelector<HTMLSelectElement>('#draft-select')!
const fileInput = document.querySelector<HTMLInputElement>('#file-input')!
const newButton = document.querySelector<HTMLButtonElement>('#new-file')!
const openButton = document.querySelector<HTMLButtonElement>('#open-file')!
const downloadButton = document.querySelector<HTMLButtonElement>('#download-file')!
const saveStatus = document.querySelector<HTMLElement>('#save-status')!
const errorMessage = document.querySelector<HTMLElement>('#demo-error')!

function noteTitle(draft: Draft) {
  const title = draft.markdown.match(/^#\s+(.+)$/m)?.[1].trim() || draft.name
  return draft.conflictOf ? title + '（并行副本）' : title
}

async function start() {
  const [store, modelSettings] = await Promise.all([openDraftStore(demoMarkdown), prepareModelSettings()])
  const initial = await store.list()
  const drafts = new Map(initial.map((draft) => [draft.id, draft]))
  let active = drafts.get(store.active) ?? initial[0]
  let loaded = { editor: active.markdown, stored: active.markdown }
  let loading = true
  let readMermaidFolds = () => active.mermaidFolds ?? []
  let queued: DraftContent | undefined
  let saving: Promise<boolean> | undefined
  let writing: DraftWrite | undefined
  let emergency: string | undefined
  let switching = false
  const channel = store.persistent && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('study-markdown-editor:notes') : undefined

  function status(message: string, saved = false) {
    saveStatus.textContent = message
    if (saved) saveStatus.dataset.saved = 'true'
    else delete saveStatus.dataset.saved
  }

  function latest(markdown: string): DraftContent {
    return {
      name: active.name,
      markdown: markdown === loaded.editor ? loaded.stored : markdown,
      mermaidFolds: readMermaidFolds(),
    }
  }

  function refreshNotes() {
    const notes = Array.from(drafts.values()).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    draftSelect.replaceChildren(...notes.map((draft) => new Option(
      noteTitle(draft.id === active.id ? { ...active, ...queued } : draft), draft.id,
    )))
    draftSelect.value = active.id
  }

  function updateCatalogue(draft: Draft) {
    if ((drafts.get(draft.id)?.revision ?? 0) > draft.revision) return
    const known = drafts.has(draft.id)
    drafts.set(draft.id, draft)
    if (!known) refreshNotes()
    else {
      const option = Array.from(draftSelect.options).find((entry) => entry.value === draft.id)
      if (option) option.text = noteTitle(draft.id === active.id ? { ...active, ...queued } : draft)
    }
  }

  function savedStatus() {
    if (!store.persistent) status('浏览器保存不可用，可下载 .md')
    else if ((drafts.get(active.id)?.revision ?? 0) > active.revision) status('此笔记已在另一页修改')
    else status(active.conflictOf ? '已保存为并行副本' : '已保存到浏览器', true)
  }

  async function drainSaves() {
    status('正在保存…')
    while (queued) {
      const content = queued
      queued = undefined
      if (sameDraftContent(active, content)) continue
      writing = makeDraftWrite(active, content)
      try {
        const previous = active.id
        active = await store.save(writing)
        updateCatalogue(active)
        if (previous !== active.id) {
          draftSelect.value = active.id
          rememberDraft(active.id)
        }
        channel?.postMessage(active.id)
      } catch {
        queued ??= content
        status('保存失败，可下载 .md')
        return false
      } finally {
        writing = undefined
      }
    }
    savedStatus()
    return true
  }

  function saveDraft(markdown: string) {
    queued = latest(markdown)
    return flushDraft()
  }

  function flushDraft(): Promise<boolean> {
    if (saving) return saving
    if (!queued || sameDraftContent(active, queued)) {
      queued = undefined
      return Promise.resolve(true)
    }
    saving = drainSaves().then((ok) => {
      saving = undefined
      return ok && queued ? flushDraft() : ok
    })
    return saving
  }

  const editor = await mountStudyMarkdownEditor(editorRoot, {
    markdown: active.markdown,
    mermaidFolds: active.mermaidFolds,
    assistant: modelSettings.assistant,
    onChange: (markdown) => { if (!loading) void saveDraft(markdown) },
    onMermaidFoldChange: () => { if (!loading) void saveDraft(editor.getMarkdown()) },
    observeActivity: recordActivity,
  })
  readMermaidFolds = editor.getMermaidFolds
  loaded = { editor: editor.getMarkdown(), stored: active.markdown }
  loading = false
  modelSettings.onChange(editor.setAssistant)

  function showError(message: string) {
    errorMessage.textContent = message
    errorMessage.hidden = !message
  }

  async function selectDraft(load: () => Promise<Draft | undefined>, message: string) {
    if (switching) return
    switching = editorRoot.inert = draftSelect.disabled = newButton.disabled = openButton.disabled = true
    try {
      if (!await saveDraft(editor.getMarkdown())) return
      const draft = await load()
      if (!draft) throw new Error('Draft unavailable')
      const previous = active
      active = draft
      loading = true
      try {
        editor.setMarkdown(draft.markdown, { resetHistory: true, mermaidFolds: draft.mermaidFolds })
        loaded = { editor: editor.getMarkdown(), stored: draft.markdown }
      } catch (error) {
        active = previous
        throw error
      } finally {
        loading = false
      }
      updateCatalogue(draft)
      rememberDraft(active.id)
      if (!saving) savedStatus()
      showError('')
    } catch {
      showError(message)
    } finally {
      switching = editorRoot.inert = draftSelect.disabled = newButton.disabled = openButton.disabled = false
      draftSelect.value = active.id
      editor.focus()
    }
  }

  function addDraft(content: DraftContent, message: string) {
    return selectDraft(async () => {
      const draft = await store.create(content)
      channel?.postMessage(draft.id)
      return draft
    }, message)
  }

  editorRoot.setAttribute('aria-busy', 'false')
  if (!saving) savedStatus()
  refreshNotes()
  rememberDraft(active.id)
  draftSelect.disabled = false
  newButton.disabled = false
  openButton.disabled = false
  downloadButton.disabled = false
  draftSelect.addEventListener('change', () => {
    const id = draftSelect.value
    if (id !== active.id) void selectDraft(() => store.get(id), '无法打开这份笔记。')
  })
  newButton.addEventListener('click', () => {
    void addDraft({ name: '未命名笔记 ' + drafts.size, markdown: '' }, '无法新建笔记。')
  })
  openButton.addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (!file) return
    try {
      await addDraft({ name: file.name.replace(/\.(?:md|markdown|txt)$/i, ''), markdown: await file.text() }, '无法导入这份笔记。')
    } catch {
      showError('无法导入这个文件，请检查 Markdown 内容。')
    }
  })
  downloadButton.addEventListener('click', () => {
    const markdown = editor.getMarkdown()
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
    const heading = noteTitle({ ...active, markdown }).replace(/[<>:"/\\|?*]/g, '').trim()
    const link = document.createElement('a')
    link.href = url
    link.download = `${heading || '学习笔记'}.md`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
  channel?.addEventListener('message', async ({ data }) => {
    if (typeof data !== 'string') return
    const draft = await store.get(data).catch(() => undefined)
    if (!draft) return
    updateCatalogue(draft)
    if (draft.id === active.id && draft.revision > active.revision && !saving) savedStatus()
  })
  window.addEventListener('pagehide', () => {
    const content = latest(editor.getMarkdown())
    if (writing) emergency = checkpointDraft(writing, sameDraftContent(writing.content, content) ? undefined : content)
    else if (!sameDraftContent(active, content)) emergency = checkpointDraft(makeDraftWrite(active, content))
  })
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted || !emergency) return
    const id = emergency
    void saveDraft(editor.getMarkdown()).then((ok) => { if (ok && store.persistent) clearDraftCheckpoint(id) })
  })
}

void start().catch(() => {
  editorRoot.setAttribute('aria-busy', 'false')
  saveStatus.textContent = '载入失败'
  errorMessage.textContent = '编辑器载入失败。刷新页面后可重试。'
  errorMessage.hidden = false
})
