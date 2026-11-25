export interface ModelConnectionDraft {
  id?: string
  name: string
  url: string
  model: string
  key?: string
}

export interface ModelConnection {
  id: string
  name: string
  url: string
  model: string
  hasKey: boolean
  readOnly?: boolean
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
