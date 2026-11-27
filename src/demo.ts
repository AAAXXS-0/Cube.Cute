import { fencedCode } from './assistant.ts'
import { recordActivity } from './diagnostics.ts'
import { mountStudyMarkdownEditor } from './editor.ts'
import { prepareModelSettings } from './model-settings.ts'
import './demo.css'

const draftKey = 'study-markdown-editor:drafts:v2'
const legacyDraftKey = 'study-markdown-editor:draft:v1'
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

interface Draft {
  name: string
  markdown: string
  mermaidFolds?: string[]
}

interface Drafts {
  active: number
  notes: Draft[]
}

function loadDrafts(): Drafts {
  let markdown = demoMarkdown
  try {
    markdown = localStorage.getItem(legacyDraftKey) ?? demoMarkdown
    const saved = JSON.parse(localStorage.getItem(draftKey) ?? 'null') as Drafts | null
    if (saved && Number.isInteger(saved.active) && Array.isArray(saved.notes) && saved.active >= 0 && saved.active < saved.notes.length
      && saved.notes.every((draft) => draft && typeof draft.name === 'string' && typeof draft.markdown === 'string')) return saved
  } catch {
    // Resume with the legacy draft or the sample when browser storage is unavailable.
  }
  return { active: 0, notes: [{ name: '学习笔记', markdown }] }
}

function noteTitle(draft: Draft) {
  return draft.markdown.match(/^#\s+(.+)$/m)?.[1].trim() || draft.name
}

async function start() {
  const drafts = loadDrafts()
  const modelSettings = await prepareModelSettings()
  const current = () => drafts.notes[drafts.active]
  let readMermaidFolds = () => current().mermaidFolds ?? []

  function saveDraft(markdown: string) {
    current().markdown = markdown
    current().mermaidFolds = readMermaidFolds()
    const option = draftSelect.options[drafts.active]
    if (option) option.text = noteTitle(current())
    try {
      localStorage.setItem(draftKey, JSON.stringify(drafts))
      saveStatus.textContent = '已保存到浏览器'
      saveStatus.dataset.saved = 'true'
    } catch {
      saveStatus.textContent = '本地保存不可用'
      delete saveStatus.dataset.saved
    }
  }

  const editor = await mountStudyMarkdownEditor(editorRoot, {
    markdown: current().markdown,
    mermaidFolds: current().mermaidFolds,
    assistant: modelSettings.assistant,
    onChange: saveDraft,
    onMermaidFoldChange: () => saveDraft(editor.getMarkdown()),
    observeActivity: recordActivity,
  })
  readMermaidFolds = editor.getMermaidFolds
  modelSettings.onChange(editor.setAssistant)

  function showError(message: string) {
    errorMessage.textContent = message
    errorMessage.hidden = !message
  }

  function refreshNotes() {
    draftSelect.replaceChildren(...drafts.notes.map((draft, index) => new Option(noteTitle(draft), String(index))))
    draftSelect.selectedIndex = drafts.active
  }

  function selectDraft(index: number) {
    if (index === drafts.active || !drafts.notes[index]) return
    current().markdown = editor.getMarkdown()
    current().mermaidFolds = readMermaidFolds()
    const previous = drafts.active
    drafts.active = index
    try {
      editor.setMarkdown(current().markdown, { resetHistory: true, mermaidFolds: current().mermaidFolds })
    } catch (error) {
      drafts.active = previous
      draftSelect.selectedIndex = previous
      throw error
    }
    refreshNotes()
    saveDraft(editor.getMarkdown())
    showError('')
    editor.focus()
  }

  function addDraft(draft: Draft) {
    drafts.notes.push(draft)
    try { selectDraft(drafts.notes.length - 1) }
    catch (error) { drafts.notes.pop(); throw error }
  }

  editorRoot.setAttribute('aria-busy', 'false')
  saveStatus.textContent = '本地草稿'
  refreshNotes()
  draftSelect.disabled = false
  newButton.disabled = false
  openButton.disabled = false
  downloadButton.disabled = false
  draftSelect.addEventListener('change', () => {
    try { selectDraft(draftSelect.selectedIndex) }
    catch { showError('无法打开这份笔记。') }
  })
  newButton.addEventListener('click', () => {
    addDraft({ name: `未命名笔记 ${drafts.notes.length}`, markdown: '' })
  })
  openButton.addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (!file) return
    try {
      addDraft({ name: file.name.replace(/\.(?:md|markdown|txt)$/i, ''), markdown: await file.text() })
    } catch {
      showError('无法导入这个文件，请检查 Markdown 内容。')
    }
  })
  downloadButton.addEventListener('click', () => {
    const markdown = editor.getMarkdown()
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
    const heading = noteTitle({ ...current(), markdown }).replace(/[<>:"/\\|?*]/g, '').trim()
    const link = document.createElement('a')
    link.href = url
    link.download = `${heading || '学习笔记'}.md`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
  window.addEventListener('pagehide', () => saveDraft(editor.getMarkdown()))
}

void start().catch(() => {
  editorRoot.setAttribute('aria-busy', 'false')
  saveStatus.textContent = '载入失败'
  errorMessage.textContent = '编辑器载入失败。刷新页面后可重试。'
  errorMessage.hidden = false
})
