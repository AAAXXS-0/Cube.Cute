import { httpMetrics, type ObserveHttp } from './diagnostics.ts'
import { parseDocumentFormatEdits, type DocumentFormatEdit, type DocumentFormatRequest } from './document-format.ts'
import { formulaForCue } from './math-symbols.ts'
import { parseReviewSuggestions, type ReviewRequest, type ReviewSuggestion } from './review-types.ts'

export interface CompletionRequest {
  prefix: string
  context: string
  suffix?: string
  heading?: string
}

export interface MarkdownAssistant {
  label: string
  source?: 'local' | 'model'
  complete(input: CompletionRequest, signal: AbortSignal, observe?: ObserveHttp): Promise<string | null>
  review?(input: ReviewRequest, signal: AbortSignal, observe?: ObserveHttp): Promise<ReviewSuggestion[]>
  format(markdown: string, signal: AbortSignal, observe?: ObserveHttp): Promise<string>
  organize?(input: DocumentFormatRequest, signal: AbortSignal, observe?: ObserveHttp): Promise<DocumentFormatEdit[]>
  diagram(description: string, signal: AbortSignal, observe?: ObserveHttp): Promise<string | null>
}

export type AssistantRequest =
  | ({ action: 'complete' } & CompletionRequest)
  | ({ action: 'review' } & ReviewRequest)
  | { action: 'format'; markdown: string }
  | ({ action: 'organize' } & DocumentFormatRequest)
  | { action: 'diagram'; description: string }

export function fencedCode(language: string, code: string): string {
  const length = Math.max(2, ...Array.from(code.matchAll(/`+/g), (match) => match[0].length)) + 1
  const fence = '`'.repeat(length)
  return `${fence}${language}\n${code}\n${fence}`
}

const listMarker = /^(?:\d{1,9}(?:[、．）)]|\.(?=\s))\s*|[-+*]\s+|[•·・]\s*)/u
const fenceMarker = /^ {0,3}(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,}|\${2,}(?=\s*$))(.*)$/
const pythonLine = /^(?:def\s+\w+\s*\(|class\s+\w+.*:\s*$|from\s+\S+\s+import\s|import\s+[\w.]+$|print\(|(?:for|while|if)\s+.+:\s*$)/u
const javascriptLine = /^(?:(?:const|let|var)\s+[\w$]+\s*(?::[^=]+)?=|(?:async\s+)?function\s+\w+\s*\(|console\.(?:log|warn|error)\(|import\s+.+\s+from\s+['"])/u

function codeLanguage(line: string): string | undefined {
  if (pythonLine.test(line)) return 'python'
  if (javascriptLine.test(line)) return /^(?:const|let|var)\s+\w+\s*:/.test(line) ? 'typescript' : 'javascript'
}

function declaredLanguage(line: string): string | undefined {
  const match = line.match(/^(?:(?:代码|示例)\s*[（(]([\w+#-]+)[)）]|([\w+#-]+)\s*(?:代码|示例)|代码)\s*[:：]\s*$/iu)
  if (!match) return
  const language = (match[1] ?? match[2] ?? '').toLowerCase()
  return ({ py: 'python', js: 'javascript', ts: 'typescript', 'c++': 'cpp', 'c#': 'csharp' } as Record<string, string>)[language] ?? language
}

function normalizeLine(line: string): string {
  return line
    .replace(/^(?:小标题|标题)\s*[:：]\s*(\S.*)$/u, '## $1')
    .replace(/^(?:\\?[#＃]){1,6}(?=[^#＃\s\\])/, (marks) => `${marks.replaceAll('\\', '').replaceAll('＃', '#')} `)
    .replace(/^＃{1,6}(?=\s)/u, (marks) => marks.replaceAll('＃', '#'))
    .replace(/^(\d{1,9})[、．）)]\s*(?=\S)/u, '$1. ')
    .replace(/^(\d{1,9})\.(?=\p{L})/u, '$1. ')
    .replace(/^[-+](?=\p{Script=Han})/u, '- ')
    .replace(/^[•·・]\s*(?=\S)/u, '- ')
    .replace(/^(?:待办|TODO)\s*[:：]\s*(?=\S)/iu, '- [ ] ')
    .replace(/^已完成\s*[:：]\s*(?=\S)/u, '- [x] ')
    .replace(/^＞\s*(?=\S)/u, '> ')
}

export function normalizeLooseMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const output: string[] = []
  let fence: string | undefined
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const marker = line.match(fenceMarker)
    if (fence || marker) {
      output.push(line)
      if (!fence && marker) fence = marker[1]
      else if (fence && marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined
      continue
    }

    const declared = declaredLanguage(line)
    const firstCode = declared === undefined ? index : index + (lines[index + 1] === '' ? 2 : 1)
    const firstLine = lines[firstCode] ?? ''
    const detected = codeLanguage(firstLine.trimStart())
    const language = declared || detected
    if (language && firstLine.trim() && !fenceMarker.test(firstLine) && (declared !== undefined || !/^\s/.test(firstLine))) {
      let end = firstCode + 1
      while (end < lines.length && lines[end].trim() && (
        declared || /^\s|^[})\]]\s*;?$|^\/\//.test(lines[end]) || codeLanguage(lines[end])
      )) end++
      if (declared !== undefined) output.push(line)
      output.push('', fencedCode(language, lines.slice(firstCode, end).join('\n')), '')
      index = end - 1
      continue
    }

    output.push(normalizeLine(line))
  }
  return output.join('\n')
}

export async function formatMarkdown(markdown: string): Promise<string> {
  const [{ format }, { default: markdownPlugin }] = await Promise.all([
    import('prettier/standalone'),
    import('prettier/plugins/markdown'),
  ])
  return format(normalizeLooseMarkdown(markdown), {
    parser: 'markdown',
    plugins: [markdownPlugin],
    proseWrap: 'preserve',
    embeddedLanguageFormatting: 'off',
  })
}

const stepIntro = /^(?:(?:首先|第一步|接着|接下来|然后|之后|随后|最后|先|再)\s*[,，、:：]?\s*)/u

function flowSteps(description: string): string[] {
  return description
    .split(/[-=]>|[→⇒⟶\n。；;！？!?]|[，,](?=\s*(?:接着|接下来|然后|之后|随后|最后|再|若|如果|否则))/u)
    .map((part) => part.trim().replace(listMarker, '').replace(stepIntro, '').trim())
    .filter((part) => part && !/^#{1,6}\s|^[：:]/.test(part))
}

function mermaidLabel(text: string): string {
  return text.replace(/["#<>]/g, (char) => `#${char.charCodeAt(0)};`)
}

export function inferFlowchart(description: string): string | null {
  const text = description.trim()
  if (!text) return null
  const branch = /(?:^|[，,。；;\n])\s*(?:如果|若)([^，,。；;\n]+)[，,]\s*(?:则|就)?\s*([^，,。；;\n]+)[，,。；;\n]+\s*(?:否则|不然)[，,]?\s*([^，,。；;\n]+)/u.exec(text)
  const graph = ['flowchart TD']
  let nextId = 1
  const addSteps = (steps: string[], from?: string, edgeLabel = ''): string | undefined => {
    for (const step of steps) {
      const id = `N${nextId++}`
      const node = `${id}["${mermaidLabel(step)}"]`
      const edge = from ? `${from} -->${edgeLabel ? `|${edgeLabel}|` : ''} ` : ''
      graph.push(`  ${edge}${node}`)
      from = id
      edgeLabel = ''
    }
    return from
  }

  if (branch) {
    const previous = addSteps(flowSteps(text.slice(0, branch.index)))
    const condition = `D{"${mermaidLabel(branch[1].trim())}？"}`
    graph.push(`  ${previous ? `${previous} --> ` : ''}${condition}`)
    const yes = addSteps([branch[2].trim()], 'D', '是')
    const no = addSteps([branch[3].trim()], 'D', '否')
    const after = flowSteps(text.slice(branch.index + branch[0].length))
    if (after.length) {
      const join = `N${nextId}`
      addSteps(after, yes)
      graph.push(`  ${no} --> ${join}`)
    }
    return graph.join('\n')
  }

  let steps = flowSteps(text)
  if (steps.length < 2) steps = text.split(/[，,]/u).map((step) => step.trim().replace(stepIntro, '')).filter(Boolean)
  if (steps.length < 2 || steps.length > 30) return null
  addSteps(steps)
  return graph.join('\n')
}

export function localCompletion({ prefix, context, suffix }: CompletionRequest): string | null {
  const formula = formulaForCue(prefix)
  if (formula) return formula
  if (suffix?.trim()) return null
  if (/(?:例如|比如)$/.test(prefix)) {
    const steps = flowSteps(context).filter((step) => step.length <= 25)
    if (steps.length >= 2) return `，可以先${steps.at(-2)}，再${steps.at(-1)}。`
    return '，可以用一个小例子检查上面的结论。'
  }
  if (/(?:复盘|回顾)[：:]$/.test(prefix)) return '我在哪一步卡住了？下次可以先验证哪个条件？'
  if (/小结[：:]$/.test(prefix)) return '先写下结论，再用一道题检验自己能否独立应用。'
  if (/(?:实验记录|解题记录)[：:]$/.test(prefix)) return '目标、执行步骤、观察到的结果。'
  return null
}

export function createLocalMarkdownAssistant(): MarkdownAssistant {
  return {
    label: '本地规则',
    source: 'local',
    async complete(input) { return localCompletion(input) },
    format: formatMarkdown,
    async diagram(description) { return inferFlowchart(description) },
  }
}

export function createHttpMarkdownAssistant(endpoint: string): MarkdownAssistant {
  async function request(input: AssistantRequest, signal: AbortSignal, observe?: ObserveHttp): Promise<string | null> {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    })
    const body = await response.json().catch(() => null)
    if (observe) observe(httpMetrics(response, body))
    if (!response.ok || !body) {
      const message = input.action === 'organize' && typeof body?.error === 'string' ? body.error : '写作助手请求失败'
      throw new Error(message)
    }
    return typeof body.result === 'string' ? body.result : null
  }

  return {
    label: '模型辅助',
    source: 'model',
    complete: (input, signal, observe) => request({ action: 'complete', ...input }, signal, observe),
    review: async (input, signal, observe) => parseReviewSuggestions(await request({ action: 'review', ...input }, signal, observe)),
    format: async (markdown, signal, observe) => (await request({ action: 'format', markdown }, signal, observe)) ?? markdown,
    organize: async (input, signal, observe) => parseDocumentFormatEdits(await request({ action: 'organize', ...input }, signal, observe)),
    diagram: (description, signal, observe) => request({ action: 'diagram', description }, signal, observe),
  }
}
