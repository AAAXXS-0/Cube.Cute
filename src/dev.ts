import { clearDiagnostics, diagnosticActions, diagnosticLimit, diagnosticPrefix, diagnosticSources, diagnosticStates, readDiagnostics, type UpstreamMetrics } from './diagnostics.ts'
import { isCompletionReasoning, type AppliedReasoning } from './model-connection-types.ts'
import './demo.css'
import './dev.css'

const filter = document.querySelector<HTMLSelectElement>('#dev-filter')!
const clear = document.querySelector<HTMLButtonElement>('#dev-clear')!
const rows = document.querySelector<HTMLTableSectionElement>('#dev-rows')!
const empty = document.querySelector<HTMLElement>('#dev-empty')!
const description = document.querySelector<HTMLElement>('#dev-description')!
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

description.textContent = `编辑器触发操作后，这里会实时更新，保留最近 ${diagnosticLimit} 条。执行耗时包含上游耗时，输入等待单独计算。`
filter.append(...Object.entries(diagnosticActions).map(([action, label]) => new Option(label, action)))

const reasoningLabels: Record<AppliedReasoning, string> = {
  provider: '服务默认',
  'thinking-disabled': 'thinking.type',
  'enable-thinking-false': 'enable_thinking',
  'reasoning-effort-none': 'reasoning_effort',
  'openrouter-off': 'reasoning.enabled',
  'thinking-enabled': 'thinking.type=enabled',
  'enable-thinking-true': 'enable_thinking=true',
  'reasoning-effort-low': 'reasoning_effort=low',
  'openrouter-on': 'reasoning.enabled=true',
}

function duration(value?: number): string {
  if (value === undefined) return '—'
  return value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(2)} s`
}

function showReasoning(upstream?: UpstreamMetrics): [string, string?] {
  const mode = upstream?.reasoning
  const requestedOff = mode !== 'provider' && isCompletionReasoning(mode)
  const request = !mode || mode === 'provider' ? mode && reasoningLabels.provider
    : (requestedOff ? '请求关闭 · ' : '请求开启 · ') + reasoningLabels[mode]
  const tokens = upstream?.reasoningTokens
  if (tokens !== undefined && tokens > 0) {
    return [`上游${requestedOff ? '仍' : ''}报告 ${tokens} 个思考 token`, request]
  }
  if (upstream?.returnedReasoning) return [`上游${requestedOff ? '仍' : ''}返回思考内容`, request]
  if (tokens === 0) return ['上游报告 0 个思考 token', request]
  return [request ? '上游未报告思考量' : '—', request]
}

function addCell(row: HTMLTableRowElement, value: string, detail?: string) {
  const cell = row.insertCell()
  cell.append(value)
  if (detail) {
    const secondary = document.createElement('small')
    secondary.textContent = detail
    cell.append(secondary)
  }
  return cell
}

function render() {
  const history = readDiagnostics()
  const matching = history.filter((row) => !filter.value || row.action === filter.value)
  const table = document.createDocumentFragment()
  for (const entry of matching) {
    const row = document.createElement('tr')
    const upstream = entry.http?.upstream
    addCell(row, clock.format(entry.at)).title = new Date(entry.at).toLocaleString('zh-CN')
    addCell(row, diagnosticActions[entry.action], diagnosticSources[entry.source])
    addCell(row, diagnosticStates[entry.state], upstream?.truncated ? '响应达到输出上限' : entry.note).dataset.state = entry.state
    addCell(row, duration(entry.waitMs))
    addCell(row, duration(entry.elapsedMs))
    addCell(row, duration(upstream?.durationMs))
    addCell(row, entry.http ? `本机 ${entry.http.status}` : '—', upstream?.status !== undefined ? `上游 ${upstream.status}` : undefined)
    addCell(row, ...showReasoning(upstream))
    table.append(row)
  }
  rows.replaceChildren(table)
  clear.disabled = history.length === 0
  empty.hidden = matching.length > 0
  empty.textContent = history.length ? '当前筛选下没有记录。' : '这里还没有记录。回编辑器触发一次操作即可查看。'
}

filter.addEventListener('change', render)
clear.addEventListener('click', () => { clearDiagnostics(); render() })
window.addEventListener('storage', (event) => {
  if (event.key === null || event.key.startsWith(diagnosticPrefix)) render()
})
render()
