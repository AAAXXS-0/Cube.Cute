export const completionReasoningModes = [
  'auto', 'provider', 'thinking-disabled', 'enable-thinking-false', 'reasoning-effort-none', 'openrouter-off',
] as const

export type CompletionReasoning = typeof completionReasoningModes[number]
const documentThinkingModes = ['thinking-enabled', 'enable-thinking-true', 'reasoning-effort-low', 'openrouter-on'] as const
export type AppliedReasoning = Exclude<CompletionReasoning, 'auto'> | typeof documentThinkingModes[number]

export function isCompletionReasoning(value: unknown): value is CompletionReasoning {
  return completionReasoningModes.some((mode) => value === mode)
}

export function isAppliedReasoning(value: unknown): value is AppliedReasoning {
  return (value !== 'auto' && isCompletionReasoning(value)) || documentThinkingModes.some((mode) => value === mode)
}

export interface ModelConnectionDraft {
  id?: string
  name: string
  url: string
  model: string
  key?: string
  completionModel?: string
  completionReasoning?: CompletionReasoning
}

export interface ModelConnection {
  id: string
  name: string
  url: string
  model: string
  hasKey: boolean
  readOnly?: boolean
  completionModel?: string
  completionReasoning?: CompletionReasoning
}

export interface ModelConnections {
  activeId: string | null
  connections: ModelConnection[]
}

export type ModelConnectionRequest =
  | { action: 'save'; draft: ModelConnectionDraft }
  | { action: 'activate'; id: string | null }
  | { action: 'test'; draft: ModelConnectionDraft }
  | { action: 'test'; id: string }
