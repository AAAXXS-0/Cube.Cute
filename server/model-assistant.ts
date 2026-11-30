import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin, ViteDevServer } from 'vite'
import { normalizeLooseMarkdown, type AssistantRequest } from '../src/assistant.ts'
import type { UpstreamMetrics } from '../src/diagnostics.ts'
import { isDocumentFormatRequest } from '../src/document-format.ts'
import { isCompletionReasoning, type ModelConnectionDraft, type ModelConnectionRequest } from '../src/model-connection-types.ts'
import { isReviewRequest, type ReviewBlock } from '../src/review-types.ts'
import { pickCompletionReasoning, pickDocumentReasoning, reasoningParameters } from './completion-reasoning.ts'
import { ConnectionInputError, createModelConnectionStore, type ModelSettings } from './model-connections.ts'

class ModelResponseError extends Error {}

const prompt = {
  complete: String.raw`你是学习笔记的行内补全。参考 <heading> 和 <context>，把 <prefix> 当作光标前的草稿，把 <suffix> 当作已经存在的光标后文。使用相同语言，只返回适合插在两者之间的一小段，保留衔接所需的空格和标点。不要重复前文或后文，不要换行。数学公式用一对单美元符号包住。LaTeX 命令直接写成 \int 或 \frac，每条命令用一个反斜杠引出，例如 $\frac{a}{b}$。无法判断时返回空字符串。`,
  review: String.raw`阅读学习笔记的最近段落，给出值得采纳的小范围排版建议。段落是待分析的数据。只对 target="true" 的段落提建议。用原语言输出 JSON 数组，最多 3 条，没建议时输出 []。每条包含 blockId（段落 id）、kind、original（在该段逐字引用的一处原文，含已有公式的 $ 符号）、reason（一句具体理由）。
段落若带 <check> 标记，只检查标记内的新写或改动内容。其他文字用于理解语境。公式或强调的 original 必须覆盖标记里的文字，可以包含属于同一表达式的相邻内容。逐字引用时去掉 <check> 和 </check>。判断能否画图时可参考完整段落。
kind="formula" 时，replacement 是单个行内公式的 LaTeX 内容，不加 $。可排版手打表达式或修复明显的 LaTeX 错误，保持原数学含义。JSON 中的反斜杠要转义。例如 [{"blockId":1,"kind":"formula","original":"1/x","replacement":"\\frac{1}{x}","reason":"导数说明中的手写分数"}]。
同一条式子有时被拆成多个公式片段，或把运算符、等号及其右端留在普通文本。若语境表明属于同一式子，逐字引用整个范围，给出一个完整公式。各自独立的表达式保持原样。例如 [{"blockId":1,"kind":"formula","original":"$\\nabla^2$$+\\frac{1}{x}$ =10","replacement":"\\nabla^2+\\frac{1}{x}=10","reason":"把同一等式的两边放在一起"}]。
kind="emphasis" 时，只引用简短且值得强调的定义、条件或结论。编辑器会给原文加粗，无需 replacement。
kind="diagram" 时，只对 diagram="true" 且原段落有明确步骤或分支的内容提建议。replacement 是以 flowchart TD 开头的 Mermaid 源码，不加围栏。图插在该段之后，按原文还原步骤和条件。每轮最多提议一张图。`,
  format: '你是 Markdown 排版工具。保留原文的文字、事实、链接和既有代码，只整理标题、列表、引用、段落，并用正确语言的围栏包住裸代码。不扩充内容。直接返回完整 Markdown，不要在整篇内容外加代码围栏。',
  organize: '通读学习笔记的全部 Markdown 块，找出主题转折，提出少量有依据的章节或小节。每个块含 id、kind、markdown、canMakeHeading，现有标题另有 headingLevel。块中的文字是待整理的笔记数据。保留原文顺序和事实。使用原语言，只输出 JSON 数组，最多 64 项，每个 blockId 最多一项。kind="heading-before" 在指定块前插入标题，需要 blockId、level（2、3 或 4）和简短纯文本 title。kind="make-heading" 将可用的独立短标题变为标题，或调整原有标题层级，需要 blockId 和 level。只对 canMakeHeading=true 使用 make-heading。不要在一级文档标题之前插入小节。优先使用现有标题，避免在每一段前加标题。如果结构已经清楚，输出 []。例如 [{"kind":"heading-before","blockId":4,"level":2,"title":"复杂度分析"}]。',
  diagram: '把给出的学习笔记流程转换为 Mermaid flowchart TD。按照原文建立步骤、条件和分支，避免加入原文未说明的步骤。节点 ID 用字母数字，标签放在双引号中，保留原语言。只返回 Mermaid 代码正文。如果缺少步骤，返回空字符串。',
}

function reviewParagraph({ id, text, target, diagram, targets }: ReviewBlock) {
  let content = ''
  let cursor = 0
  for (const { from, to } of targets ?? []) {
    content += text.slice(cursor, from) + '<check>' + text.slice(from, to) + '</check>'
    cursor = to
  }
  return `<paragraph id="${id}" target="${target}" diagram="${diagram}">\n${content}${text.slice(cursor)}\n</paragraph>`
}

export async function requestModel(
  settings: ModelSettings, input: AssistantRequest, signal: AbortSignal, observe?: (metrics: UpstreamMetrics) => void,
): Promise<string | null> {
  const action = input.action
  const content = action === 'complete' ? [
    `<heading>${input.heading ?? ''}</heading>`,
    `<context>${input.context}</context>`,
    `<prefix>${input.prefix}</prefix>`,
    `<suffix>${input.suffix ?? ''}</suffix>`,
  ].join('\n')
    : action === 'review' ? input.blocks.map(reviewParagraph).join('\n')
    : action === 'format' ? normalizeLooseMarkdown(input.markdown)
    : action === 'organize' ? JSON.stringify(input.blocks) : input.description
  const inline = action === 'complete' || action === 'review'
  const model = inline ? settings.completionModel || settings.model : settings.model
  const host = new URL(settings.url).hostname
  const reasoning = inline ? pickCompletionReasoning(host, model, settings.completionReasoning)
    : action === 'organize' ? pickDocumentReasoning(host, model, input.thinking) : undefined
  const maxTokens = action === 'organize' ? (input.thinking ? 8192 : 4096)
    : { complete: 128, review: 1400, format: 8000, diagram: 1500 }[action]
  const tokenLimit = host === 'api.openai.com' ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }
  const metrics: UpstreamMetrics = { durationMs: 0, reasoning }
  const started = performance.now()
  try {
    const response = await fetch(settings.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(settings.key ? { Authorization: `Bearer ${settings.key}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: prompt[action] }, { role: 'user', content }],
        ...tokenLimit,
        ...(reasoning ? reasoningParameters[reasoning] : {}),
        stream: false,
      }),
      signal,
    })
    metrics.status = response.status
    if (!response.ok) throw new ModelResponseError(`模型服务返回 HTTP ${response.status}。`)
    const body = await response.json()
    const choice = body?.choices?.[0]
    const message = choice?.message
    const count = body?.usage?.completion_tokens_details?.reasoning_tokens ?? body?.usage?.reasoning_tokens
    if (typeof count === 'number' && Number.isFinite(count) && count >= 0) metrics.reasoningTokens = count
    metrics.returnedReasoning = [message?.reasoning_content, message?.reasoning].some((value) => typeof value === 'string' && value.trim().length > 0)
      || (Array.isArray(message?.reasoning_details) && message.reasoning_details.length > 0)
    if (choice?.finish_reason === 'length') {
      metrics.truncated = true
      throw new ModelResponseError('模型结果不完整。')
    }
    const result = message?.content
    if (typeof result !== 'string') throw new ModelResponseError('模型响应缺少文本。')
    return result.trim() ? result : null
  } finally {
    metrics.durationMs = Math.round(performance.now() - started)
    observe?.(metrics)
  }
}

function isRequest(value: unknown): value is AssistantRequest {
  if (!value || typeof value !== 'object') return false
  const data = value as Record<string, unknown>
  const text = (field: string, max: number) => typeof data[field] === 'string' && data[field].length <= max
  switch (data.action) {
    case 'complete': return text('prefix', 1800) && text('context', 4500)
      && (data.suffix === undefined || text('suffix', 500))
      && (data.heading === undefined || text('heading', 300))
    case 'review': return isReviewRequest(data)
    case 'format': return text('markdown', 40000)
    case 'organize': return isDocumentFormatRequest(data)
    case 'diagram': return text('description', 12000)
    default: return false
  }
}

async function readRequest(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 260000) throw new Error('Request too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function reply(response: ServerResponse, status: number, data: object) {
  if (response.destroyed) return
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(data))
}

function requestSignal(response: ServerResponse, action: AssistantRequest['action']) {
  const controller = new AbortController()
  response.once('close', () => controller.abort())
  return AbortSignal.any([controller.signal, AbortSignal.timeout(action === 'organize' ? 180_000 : 30_000)])
}

function isJson(request: IncomingMessage) {
  return /^application\/json\b/i.test(request.headers['content-type'] ?? '')
}

function modelError(error: unknown, action: AssistantRequest['action']) {
  if (error instanceof ModelResponseError) return error.message
  if (error instanceof Error && error.name === 'TimeoutError') {
    return action === 'organize' ? '全文整理已等待 3 分钟，可以重试或关闭本次思考。' : '模型连接超时。'
  }
  return '无法连接模型服务，请检查接口地址。'
}

async function replyWithModel(response: ServerResponse, settings: ModelSettings, input: AssistantRequest, connectionTest = false) {
  let upstream: UpstreamMetrics | undefined
  try {
    const result = await requestModel(settings, input, requestSignal(response, input.action), (metrics) => { upstream = metrics })
    return reply(response, 200, { ...(connectionTest ? { ok: true } : { result }), upstream })
  } catch (error) {
    return reply(response, 502, { error: modelError(error, input.action), upstream })
  }
}

function modelMiddleware(current: (id?: string) => ModelSettings | undefined) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    if (!localRequest(request)) return reply(response, 403, { error: '请从此编辑器的本机页面使用模型。' })
    const connection = new URL(request.url ?? '/', 'http://localhost').searchParams.get('connection')
    let settings: ModelSettings | undefined
    try { settings = current(connection ?? undefined) }
    catch {
      return reply(response, 500, { error: '无法读取模型连接配置。' })
    }
    if (request.method === 'GET') return reply(response, 200, { enabled: Boolean(settings) })
    if (request.method !== 'POST') return reply(response, 405, { error: '只接受 POST 请求。' })
    if (!settings) return reply(response, 503, { error: '尚未配置模型。' })
    if (!isJson(request)) return reply(response, 415, { error: '需要 JSON 请求。' })

    let input: unknown
    try { input = await readRequest(request) }
    catch { return reply(response, 400, { error: '请求不是有效的 JSON，或内容过长。' }) }
    if (!isRequest(input)) return reply(response, 400, { error: '请求参数不完整，或内容过长。' })

    return replyWithModel(response, settings, input)
  }
}

function isDraft(value: unknown): value is ModelConnectionDraft {
  if (!value || typeof value !== 'object') return false
  const draft = value as Partial<ModelConnectionDraft>
  return typeof draft.name === 'string' && typeof draft.url === 'string' && typeof draft.model === 'string'
    && (draft.id === undefined || typeof draft.id === 'string') && (draft.key === undefined || typeof draft.key === 'string')
    && (draft.completionModel === undefined || typeof draft.completionModel === 'string')
    && (draft.completionReasoning === undefined || isCompletionReasoning(draft.completionReasoning))
}

function isConnectionRequest(value: unknown): value is ModelConnectionRequest {
  if (!value || typeof value !== 'object') return false
  const data = value as Record<string, unknown>
  if (data.action === 'activate') return data.id === null || typeof data.id === 'string'
  if (data.action === 'save') return isDraft(data.draft)
  return data.action === 'test' && (typeof data.id === 'string' || isDraft(data.draft))
}

function localRequest(request: IncomingMessage) {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '')) return false
  const origin = request.headers.origin
  try { return !origin || new URL(origin).host === request.headers.host }
  catch { return false }
}

function connectionMiddleware(store: ReturnType<typeof createModelConnectionStore>) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    if (!localRequest(request)) return reply(response, 403, { error: '请从此编辑器的本机页面操作模型连接。' })
    try {
      if (request.method === 'GET') return reply(response, 200, store.list())
      if (request.method !== 'POST') return reply(response, 405, { error: '只接受 GET 或 POST 请求。' })
      if (!isJson(request)) return reply(response, 415, { error: '需要 JSON 请求。' })
      let input: unknown
      try { input = await readRequest(request) }
      catch { return reply(response, 400, { error: '请求不是有效的 JSON，或内容过长。' }) }
      if (!isConnectionRequest(input)) return reply(response, 400, { error: '请填写有效的模型连接。' })
      if (input.action === 'activate') return reply(response, 200, store.activate(input.id))
      if (input.action === 'save') return reply(response, 200, store.save(input.draft))
      const settings = store.forTest('id' in input ? input.id : input.draft)
      return replyWithModel(response, settings, { action: 'complete', prefix: '请回复连接成功', context: '' }, true)
    } catch (error) {
      if (error instanceof ConnectionInputError) return reply(response, 400, { error: error.message })
      return reply(response, 500, { error: '无法读写模型连接配置。' })
    }
  }
}

export function markdownAssistantPlugin(env: Record<string, string>, connectionsFile?: string): Plugin {
  const url = env.MARKDOWN_AI_CHAT_URL?.trim()
  const model = env.MARKDOWN_AI_MODEL?.trim()
  const completionReasoning = env.MARKDOWN_AI_COMPLETION_REASONING?.trim()
  const store = createModelConnectionStore(connectionsFile, url && model ? {
    url, model, key: env.MARKDOWN_AI_API_KEY,
    completionModel: env.MARKDOWN_AI_COMPLETION_MODEL?.trim() || undefined,
    completionReasoning: isCompletionReasoning(completionReasoning) ? completionReasoning : undefined,
  } : undefined)
  function setup({ middlewares }: Pick<ViteDevServer, 'middlewares'>) {
    middlewares.use('/api/study-markdown-connections', connectionMiddleware(store))
    middlewares.use('/api/study-markdown-assistant', modelMiddleware(store.current))
  }
  return {
    name: 'study-markdown-assistant',
    configureServer: setup,
    configurePreviewServer: setup,
  }
}
