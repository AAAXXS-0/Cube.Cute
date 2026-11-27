import type { AppliedReasoning, CompletionReasoning } from '../src/model-connection-types.ts'

export const reasoningParameters = {
  provider: {},
  'thinking-disabled': { thinking: { type: 'disabled' } },
  'enable-thinking-false': { enable_thinking: false },
  'reasoning-effort-none': { reasoning_effort: 'none' },
  'openrouter-off': { reasoning: { enabled: false } },
  'thinking-enabled': { thinking: { type: 'enabled' } },
  'enable-thinking-true': { enable_thinking: true },
  'reasoning-effort-low': { reasoning_effort: 'low' },
  'openrouter-on': { reasoning: { enabled: true } },
} satisfies Record<AppliedReasoning, object>

const openAiEffortOff = /^gpt-5\.[124](?:-\d{4}-\d{2}-\d{2})?$/i
const deepSeekHybrid = /^deepseek-(?:chat|flash|v4-flash|v4-pro)$/i
const qwenHybrid = /^qwen3\.[56]-(?:plus|flash)(?:-\d{4}-\d{2}-\d{2})?$/i
const qwen38Flash = /^qwen3\.8-flash(?:-\d{4}-\d{2}-\d{2})?$/i

export function pickCompletionReasoning(host: string, model: string, mode: CompletionReasoning = 'auto'): Exclude<CompletionReasoning, 'auto'> {
  if (mode !== 'auto') return mode
  if (host === 'api.deepseek.com' && deepSeekHybrid.test(model)) return 'thinking-disabled'
  if (host === 'api.openai.com' && openAiEffortOff.test(model)) return 'reasoning-effort-none'
  const modelStudio = /^dashscope(?:-intl|-us)?\.aliyuncs\.com$/.test(host) || host.endsWith('.maas.aliyuncs.com')
  if (modelStudio) {
    if (qwen38Flash.test(model)) return 'reasoning-effort-none'
    if (qwenHybrid.test(model)) return 'enable-thinking-false'
  }
  if (host === 'openrouter.ai') {
    const [vendor, name] = model.toLowerCase().split('/')
    if ((vendor === 'openai' && openAiEffortOff.test(name ?? ''))
      || (vendor === 'deepseek' && deepSeekHybrid.test(name ?? ''))
      || (vendor === 'qwen' && qwenHybrid.test(name ?? ''))) return 'openrouter-off'
  }
  return 'provider'
}

const thinkingModes = {
  provider: 'provider',
  'thinking-disabled': 'thinking-enabled',
  'enable-thinking-false': 'enable-thinking-true',
  'reasoning-effort-none': 'reasoning-effort-low',
  'openrouter-off': 'openrouter-on',
} as const

export function pickDocumentReasoning(host: string, model: string, thinking: boolean): AppliedReasoning {
  const off = pickCompletionReasoning(host, model)
  return thinking ? thinkingModes[off] : off
}
