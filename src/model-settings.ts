import { createHttpMarkdownAssistant, createLocalMarkdownAssistant, type MarkdownAssistant } from './assistant.ts'
import { httpMetrics, recordActivity } from './diagnostics.ts'
import type { CompletionReasoning, ModelConnection, ModelConnectionDraft, ModelConnectionRequest, ModelConnections } from './model-connection-types.ts'

const local = createLocalMarkdownAssistant()

export async function prepareModelSettings() {
  const modelEndpoint = new URL('./api/study-markdown-assistant', document.baseURI).href
  const connectionEndpoint = new URL('./api/study-markdown-connections', document.baseURI).href
  const get = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!
  const dialog = get<HTMLDialogElement>('model-dialog')
  const select = get<HTMLSelectElement>('active-model')
  const add = get<HTMLButtonElement>('add-model')
  const form = get<HTMLFormElement>('model-form')
  const fields = get<HTMLFieldSetElement>('model-fields')
  const name = get<HTMLInputElement>('model-name')
  const serviceUrl = get<HTMLInputElement>('model-url')
  const model = get<HTMLInputElement>('model-id')
  const completionModel = get<HTMLInputElement>('completion-model')
  const completionReasoning = get<HTMLSelectElement>('completion-reasoning')
  const key = get<HTMLInputElement>('model-key')
  const clearKey = get<HTMLInputElement>('clear-model-key')
  const clearLabel = get('clear-model-key-label')
  const save = get<HTMLButtonElement>('save-model')
  const test = get<HTMLButtonElement>('test-model')
  const status = get('model-test-result')
  let editing: ModelConnection | undefined
  let state: ModelConnections = { activeId: null, connections: [] }
  let available = false
  let onAssistantChange: ((assistant: MarkdownAssistant) => void) | undefined

  async function request<T>(payload?: ModelConnectionRequest): Promise<T> {
    const activity = recordActivity({ action: payload ? `models-${payload.action}` : 'models-read', source: 'settings' })
    try {
      const response = await fetch(connectionEndpoint, payload ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(35000),
      } : { signal: AbortSignal.timeout(1500) })
      const data = await response.json().catch(() => null)
      activity.receive(httpMetrics(response, data))
      if (!response.ok || !data) throw new Error(typeof data?.error === 'string' ? data.error : '模型连接暂时不可用。')
      activity.finish('success')
      return data as T
    } catch (error) {
      activity.finish('error')
      throw error
    }
  }

  function assistant() {
    const active = state.connections.find((connection) => connection.id === state.activeId)
    if (!active) return local
    const endpoint = new URL(modelEndpoint)
    endpoint.searchParams.set('connection', active.id)
    return { ...createHttpMarkdownAssistant(endpoint.href), label: `模型辅助 · ${active.name}` }
  }

  function notify(message: string, error = false) {
    status.textContent = message
    status.hidden = !message
    status.dataset.error = String(error)
  }

  function busy(value: boolean) {
    const disabled = value || !available
    select.disabled = disabled
    add.disabled = disabled
    fields.disabled = disabled || Boolean(editing?.readOnly)
    test.disabled = disabled
    save.disabled = disabled || Boolean(editing?.readOnly)
  }

  function showConnection(connection?: ModelConnection) {
    editing = connection
    name.value = connection?.name ?? ''
    serviceUrl.value = connection?.url ?? ''
    model.value = connection?.model ?? ''
    completionModel.value = connection?.completionModel ?? ''
    completionReasoning.value = connection?.completionReasoning ?? 'auto'
    key.value = ''
    key.placeholder = connection?.hasKey ? '已保存，留空沿用' : '无需鉴权可留空'
    clearKey.checked = false
    clearLabel.hidden = Boolean(connection?.readOnly) || !connection?.hasKey
    save.hidden = Boolean(connection?.readOnly)
  }

  function apply(next: ModelConnections) {
    state = next
    select.replaceChildren(new Option('本地规则', ''), ...state.connections.map((connection) => new Option(connection.name, connection.id)))
    select.value = state.activeId ?? ''
    showConnection(state.connections.find((connection) => connection.id === state.activeId))
  }

  function draft(): ModelConnectionDraft {
    return {
      id: editing?.id, name: name.value, url: serviceUrl.value, model: model.value,
      key: clearKey.checked ? '' : key.value || undefined,
      completionModel: completionModel.value, completionReasoning: completionReasoning.value as CompletionReasoning,
    }
  }

  async function run(message: string, action: () => Promise<void>) {
    busy(true)
    notify(message)
    try { await action() }
    catch (error) { notify(error instanceof Error ? error.message : '模型连接暂时不可用。', true) }
    finally { busy(false) }
  }

  try {
    const loaded = await request<ModelConnections>()
    if (Array.isArray(loaded.connections)) {
      available = true
      apply(loaded)
    }
  } catch {
    // The static build without the local server can use the local rules.
  }
  busy(false)

  get('model-settings').addEventListener('click', () => {
    if (!available) notify('请用 start.cmd 启动本机服务后配置模型。')
    dialog.showModal()
  })
  get('close-model').addEventListener('click', () => dialog.close())
  add.addEventListener('click', () => {
    showConnection()
    busy(false)
    notify('')
    name.focus()
  })
  select.addEventListener('change', () => {
    const id = select.value || null
    void run('正在切换模型…', async () => {
      try {
        apply(await request<ModelConnections>({ action: 'activate', id }))
        onAssistantChange?.(assistant())
        notify(id ? '已切换模型。' : '已切换到本地规则。')
      } catch (error) {
        select.value = state.activeId ?? ''
        throw error
      }
    })
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const values = draft()
    void run('正在保存连接…', async () => {
      apply(await request<ModelConnections>({ action: 'save', draft: values }))
      onAssistantChange?.(assistant())
      notify('连接已保存并启用。')
    })
  })
  test.addEventListener('click', () => {
    if (!editing?.readOnly && !form.reportValidity()) return
    const payload: ModelConnectionRequest = editing?.readOnly ? { action: 'test', id: editing.id } : { action: 'test', draft: draft() }
    void run('正在测试连接…', async () => {
      await request<{ ok: boolean }>(payload)
      notify('模型连接成功。')
    })
  })

  return { assistant: assistant(), onChange(callback: (assistant: MarkdownAssistant) => void) { onAssistantChange = callback } }
}
