import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isCompletionReasoning, type CompletionReasoning, type ModelConnectionDraft, type ModelConnections } from '../src/model-connection-types.ts'

export interface ModelSettings {
  url: string
  model: string
  key?: string
  completionModel?: string
  completionReasoning?: CompletionReasoning
}

interface SavedConnection extends ModelSettings {
  id: string
  name: string
}

interface ConnectionFile {
  activeId: string | null
  connections: SavedConnection[]
}

export class ConnectionInputError extends Error {}

const environmentId = 'environment'

function completionUrl(value: string): string {
  let url: URL
  try { url = new URL(value.trim()) }
  catch { throw new ConnectionInputError('请输入 http:// 或 https:// 开头的服务地址。') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new ConnectionInputError('请输入有效的 HTTP 或 HTTPS 模型地址。')
  }
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = path.endsWith('/chat/completions') ? path : `${path || '/v1'}/chat/completions`
  url.hash = ''
  return url.href
}

function isSavedConnection(value: unknown): value is SavedConnection {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<SavedConnection>
  return typeof entry.id === 'string' && typeof entry.name === 'string' && typeof entry.url === 'string'
    && typeof entry.model === 'string' && (entry.key === undefined || typeof entry.key === 'string')
    && (entry.completionModel === undefined || typeof entry.completionModel === 'string')
    && (entry.completionReasoning === undefined || isCompletionReasoning(entry.completionReasoning))
}

export function createModelConnectionStore(file: string | undefined, environment?: ModelSettings) {
  const initial: ConnectionFile = { activeId: environment ? environmentId : null, connections: [] }
  const envConnection: SavedConnection | undefined = environment && { ...environment, id: environmentId, name: '环境变量连接' }
  let memory = initial

  function read(): ConnectionFile {
    if (!file) return memory
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<ConnectionFile> | null
      if (saved && (saved.activeId === null || typeof saved.activeId === 'string')
        && Array.isArray(saved.connections) && saved.connections.every(isSavedConnection)) {
        return { activeId: saved.activeId, connections: saved.connections }
      }
      throw new Error('Invalid saved model connections')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return initial
      throw error
    }
  }

  function write(next: ConnectionFile) {
    if (!file) {
      memory = next
      return
    }
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      renameSync(temporary, file)
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  function find(state: ConnectionFile, id: string | null) {
    return id === environmentId ? envConnection : state.connections.find((entry) => entry.id === id)
  }

  function describe(state: ConnectionFile): ModelConnections {
    const connections = envConnection ? [envConnection, ...state.connections] : state.connections
    return {
      activeId: find(state, state.activeId)?.id ?? null,
      connections: connections.map(({ id, name, url, model, key, completionModel, completionReasoning }) => ({
        id, name, url, model, completionModel, completionReasoning, hasKey: Boolean(key), readOnly: id === environmentId,
      })),
    }
  }

  function resolveDraft(state: ConnectionFile, draft: ModelConnectionDraft): SavedConnection {
    const previous = draft.id ? state.connections.find((entry) => entry.id === draft.id) : undefined
    if (draft.id && !previous) throw new ConnectionInputError('这条连接已不可用，请重新选择。')
    const model = draft.model.trim()
    if (!model) throw new ConnectionInputError('请填写服务商提供的模型 ID。')
    return {
      id: previous?.id ?? randomUUID(),
      name: draft.name.trim() || model,
      url: completionUrl(draft.url),
      model,
      key: draft.key === undefined ? previous?.key : draft.key.trim() || undefined,
      completionModel: draft.completionModel === undefined ? previous?.completionModel : draft.completionModel.trim() || undefined,
      completionReasoning: draft.completionReasoning ?? previous?.completionReasoning,
    }
  }

  return {
    list: () => describe(read()),
    current(id?: string) {
      const state = read()
      return find(state, id ?? state.activeId)
    },
    forTest(draft: ModelConnectionDraft | string) {
      const state = read()
      const connection = typeof draft === 'string' ? find(state, draft) : resolveDraft(state, draft)
      if (!connection) throw new ConnectionInputError('请先选择或填写模型连接。')
      return connection
    },
    save(draft: ModelConnectionDraft) {
      const state = read()
      const connection = resolveDraft(state, draft)
      const connections = draft.id ? state.connections.map((entry) => entry.id === connection.id ? connection : entry)
        : [...state.connections, connection]
      const next = { activeId: connection.id, connections }
      write(next)
      return describe(next)
    },
    activate(id: string | null) {
      const state = read()
      if (id !== null && !find(state, id)) throw new ConnectionInputError('这条连接已不可用，请重新选择。')
      const next = { ...state, activeId: id }
      write(next)
      return describe(next)
    },
  }
}
