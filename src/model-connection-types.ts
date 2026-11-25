export const completionReasoningModes = [
  'auto', 'provider', 'thinking-disabled', 'enable-thinking-false', 'reasoning-effort-none', 'openrouter-off',
] as const

export type CompletionReasoning = typeof completionReasoningModes[number]
export type AppliedReasoning = Exclude<CompletionReasoning, 'auto'>

export function isCompletionReasoning(value: unknown): value is CompletionReasoning {
  return completionReasoningModes.some((mode) => value === mode)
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
