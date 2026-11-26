import type { Node } from '@milkdown/kit/prose/model'
import { getCurrentWatcher, onWatcherCleanup } from 'vue'

let mermaid: Promise<typeof import('mermaid').default> | undefined
let renderId = 0
// One watcher per Crepe code block. Keep the last successful SVG for that block.
const lastGoodPreviews = new WeakMap<object, string>()

export function isMermaidBlock(node: Node | null): boolean {
  return node?.type.name === 'code_block' && String(node.attrs.language).toLowerCase() === 'mermaid'
}

function loadMermaid() {
  mermaid ??= import('mermaid').then(({ default: engine }) => {
    engine.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
      themeVariables: {
        primaryColor: '#eef0fb',
        primaryBorderColor: '#a8b0d4',
        primaryTextColor: '#25284a',
        lineColor: '#777f9d',
        secondaryColor: '#e8f4ef',
        tertiaryColor: '#faf8f1',
      },
      flowchart: { htmlLabels: false, curve: 'linear' },
    })
    return engine
  })
  return mermaid
}

export async function validateFlowchart(result: string): Promise<string> {
  const trimmed = result.trim()
  const code = trimmed.match(/^(`{3,}|~{3,})(?:mermaid)?[ \t]*\r?\n([\s\S]*?)\r?\n\1$/i)?.[2]?.trim() ?? trimmed
  if (!/^(?:flowchart|graph)\s+(?:TD|TB|BT|LR|RL)\b/.test(code)) {
    throw new Error('生成结果缺少 Mermaid 流程图定义。')
  }
  const engine = await loadMermaid()
  if (!(await engine.parse(code, { suppressErrors: true }))) throw new Error('生成的 Mermaid 语法有误，可以重试。')
  return code
}

export async function renderMermaidSvg(code: string): Promise<string> {
  const engine = await loadMermaid()
  const { svg } = await engine.render(`study-mermaid-${++renderId}`, code)
  return svg
}

export function mermaidCodePreview(
  language: string,
  code: string,
  applyPreview: (preview: string) => void,
): string | null {
  const watcher = getCurrentWatcher()
  if (language.toLowerCase() !== 'mermaid') {
    if (watcher) lastGoodPreviews.delete(watcher)
    return null
  }
  const source = code.trim()
  if (!source) {
    if (watcher) lastGoodPreviews.delete(watcher)
    return '<div class="study-mermaid-preview">输入 Mermaid 代码后预览图形。</div>'
  }
  const previous = watcher ? lastGoodPreviews.get(watcher) : undefined
  const fallback = previous
    ? `<div class="study-mermaid-fallback" role="img" aria-label="上一张有效流程图">${previous}</div>`
    : ''

  let stale = false
  const timer = window.setTimeout(async () => {
    try {
      const engine = await loadMermaid()
      if (stale) return
      if (!(await engine.parse(source, { suppressErrors: true }))) throw new Error('Invalid Mermaid')
      if (stale) return
      const svg = await renderMermaidSvg(source)
      if (stale) return
      if (watcher) lastGoodPreviews.set(watcher, svg)
      applyPreview(`<div class="study-mermaid-preview" role="img" aria-label="Mermaid 流程图">${svg}</div>`)
    } catch {
      if (stale) return
      const hint = previous ? '当前显示上一张有效图。' : '打开代码可检查 Mermaid 语法。'
      applyPreview(`<div class="study-mermaid-preview" data-invalid="true"><span role="status">流程图暂时无法渲染。${hint}</span>${fallback}</div>`)
    }
  }, 100)
  onWatcherCleanup(() => {
    stale = true
    window.clearTimeout(timer)
  }, true)
  return `<div class="study-mermaid-preview" aria-busy="true"><span>正在渲染流程图…</span>${fallback}</div>`
}
