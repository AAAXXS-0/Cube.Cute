import { isCompletionReasoning, type AppliedReasoning } from './model-connection-types.ts'

export const diagnosticActions = {
  complete: '行内补全',
  review: '前序文本检查',
  format: '整理格式',
  diagram: '生成 Mermaid',
  'models-read': '读取模型连接',
  'models-save': '保存模型连接',
  'models-activate': '切换模型连接',
  'models-test': '测试模型连接',
} as const

export const diagnosticStates = {
  running: '进行中',
  success: '完成',
  empty: '无结果',
  cancelled: '已取消',
  error: '失败',
} as const

export const diagnosticSources = { local: '本地规则', model: '模型请求', settings: '连接设置', host: '宿主助手' } as const

type DiagnosticAction = keyof typeof diagnosticActions
type DiagnosticState = keyof typeof diagnosticStates
type DiagnosticSource = keyof typeof diagnosticSources

export interface UpstreamMetrics {
  durationMs: number
  status?: number
  reasoning?: AppliedReasoning
  reasoningTokens?: number
  returnedReasoning?: boolean
  truncated?: boolean
}

export interface HttpMetrics {
  status: number
  upstream?: UpstreamMetrics
}

interface DiagnosticStart {
  action: DiagnosticAction
  source: DiagnosticSource
  waitMs?: number
}

interface DiagnosticRow extends DiagnosticStart {
  at: number
  state: DiagnosticState
  elapsedMs?: number
  http?: HttpMetrics
  note?: string
}

export interface DiagnosticSpan {
  receive(metrics: HttpMetrics): void
  finish(state: Exclude<DiagnosticState, 'running'>, note?: string): void
}

export type ObserveActivity = (start: DiagnosticStart) => DiagnosticSpan
export type ObserveHttp = (metrics: HttpMetrics) => void

export const diagnosticPrefix = 'study-markdown-editor:diagnostic:v1:'
export const diagnosticLimit = 60

function nonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export function httpMetrics(response: Response, body: { upstream?: unknown } | null): HttpMetrics {
  const value = body?.upstream
  if (!value || typeof value !== 'object') return { status: response.status }
  const data = value as Partial<Record<keyof UpstreamMetrics, unknown>>
  if (!nonNegativeNumber(data.durationMs)) return { status: response.status }
  return {
    status: response.status,
    upstream: {
      durationMs: data.durationMs,
      status: nonNegativeNumber(data.status) ? data.status : undefined,
      reasoning: isCompletionReasoning(data.reasoning) && data.reasoning !== 'auto' ? data.reasoning : undefined,
      reasoningTokens: nonNegativeNumber(data.reasoningTokens) ? data.reasoningTokens : undefined,
      returnedReasoning: data.returnedReasoning === true,
      truncated: data.truncated === true,
    },
  }
}

function keys() {
  return Object.keys(localStorage).filter((key) => key.startsWith(diagnosticPrefix)).sort()
}

export const recordActivity: ObserveActivity = (start) => {
  const at = Date.now()
  const started = performance.now()
  const key = diagnosticPrefix + at + '-' + Math.random().toString(36).slice(2)
  const row: DiagnosticRow = { ...start, at, state: 'running' }
  try {
    localStorage.setItem(key, JSON.stringify(row))
    const existing = keys()
    for (const old of existing.slice(0, Math.max(0, existing.length - diagnosticLimit))) localStorage.removeItem(old)
  } catch {
    // Browser storage is optional for editors hosted in a restricted frame.
  }
  return {
    receive(metrics) { row.http = metrics },
    finish(state, note) {
      try {
        if (!localStorage.getItem(key)) return
        row.state = state
        row.elapsedMs = Math.round(performance.now() - started)
        row.note = note
        localStorage.setItem(key, JSON.stringify(row))
      } catch {
        // A diagnostic failure must not interrupt an editing action.
      }
    },
  }
}

export function readDiagnostics(): DiagnosticRow[] {
  try {
    return keys().reverse().flatMap((key): DiagnosticRow[] => {
      try {
        const row = JSON.parse(localStorage.getItem(key) ?? 'null') as DiagnosticRow | null
        return row && nonNegativeNumber(row.at) && Object.hasOwn(diagnosticActions, row.action)
          && Object.hasOwn(diagnosticSources, row.source) && Object.hasOwn(diagnosticStates, row.state) ? [row] : []
      } catch { return [] }
    })
  } catch { return [] }
}

export function clearDiagnostics() {
  try { for (const key of keys()) localStorage.removeItem(key) }
  catch { /* Storage may be unavailable. */ }
}
