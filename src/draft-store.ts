export interface DraftContent {
  name: string
  markdown: string
  mermaidFolds?: string[]
}

export interface Draft extends DraftContent {
  id: string
  revision: number
  createdAt: number
  conflictOf?: string
  lastWrite?: string
}

export interface DraftWrite {
  id: string
  baseId: string
  revision: number
  content: DraftContent
}

interface DraftCheckpoint {
  write: DraftWrite
  next?: { id: string; content: DraftContent }
}

interface NoteStore {
  get(id: string): Promise<Draft | undefined>
  getAll(): Promise<Draft[]>
  put(draft: Draft): Promise<unknown>
}

const databaseName = 'study-markdown-editor'
const notesStore = 'notes'
const legacyKey = 'study-markdown-editor:drafts:v2'
const legacySingleKey = 'study-markdown-editor:draft:v1'
const activeKey = 'study-markdown-editor:active-note:v3'
const checkpointPrefix = 'study-markdown-editor:pending-note:v3:'

function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function draftContent(value: unknown): value is DraftContent {
  if (!value || typeof value !== 'object') return false
  const draft = value as Partial<DraftContent>
  return typeof draft.name === 'string' && typeof draft.markdown === 'string'
    && (draft.mermaidFolds === undefined || (Array.isArray(draft.mermaidFolds) && draft.mermaidFolds.every((key) => typeof key === 'string')))
}

function legacyDrafts(demo: string) {
  let markdown = demo
  try {
    markdown = localStorage.getItem(legacySingleKey) ?? demo
    const saved = JSON.parse(localStorage.getItem(legacyKey) ?? 'null') as { active?: number; notes?: unknown } | null
    if (Array.isArray(saved?.notes) && saved.notes.length > 0 && saved.notes.every(draftContent)) {
      const notes = saved.notes.map((note, index): Draft => ({
        name: note.name, markdown: note.markdown, mermaidFolds: note.mermaidFolds,
        id: 'legacy-' + index, createdAt: index, revision: 1,
      }))
      return { notes, active: notes[saved.active ?? 0]?.id ?? notes[0].id }
    }
  } catch { /* Legacy storage may be unavailable. */ }
  const first: Draft = { id: 'legacy-0', name: '学习笔记', markdown, createdAt: 0, revision: 1 }
  return { notes: [first], active: first.id }
}

function readActive(fallback: string) {
  try { return sessionStorage.getItem(activeKey) ?? localStorage.getItem(activeKey) ?? fallback }
  catch { return fallback }
}

export function rememberDraft(id: string) {
  try { sessionStorage.setItem(activeKey, id) } catch { /* Storage may be unavailable. */ }
  try { localStorage.setItem(activeKey, id) } catch { /* Storage may be unavailable. */ }
}

export function sameDraftContent(first: DraftContent, second: DraftContent) {
  const folds = first.mermaidFolds ?? []
  const other = second.mermaidFolds ?? []
  return first.name === second.name && first.markdown === second.markdown
    && folds.length === other.length && folds.every((key, index) => key === other[index])
}

export function makeDraftWrite(base: Draft, content: DraftContent): DraftWrite {
  return { id: newId(), baseId: base.id, revision: base.revision, content }
}

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result)
    operation.onerror = () => reject(operation.error)
  })
}

async function openDatabase(): Promise<IDBDatabase> {
  const open = indexedDB.open(databaseName, 1)
  open.onupgradeneeded = () => { open.result.createObjectStore(notesStore, { keyPath: 'id' }) }
  const database = await request(open)
  database.onversionchange = () => database.close()
  return database
}

async function withNotes<T>(database: IDBDatabase, mode: IDBTransactionMode, use: (store: NoteStore) => Promise<T>) {
  const transaction = database.transaction(notesStore, mode)
  const store = transaction.objectStore(notesStore)
  const complete = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('Draft transaction aborted'))
  })
  // A read may fail before we get to await the transaction.
  void complete.catch(() => {})
  try {
    const result = await use({
      get: (id) => request(store.get(id)),
      getAll: () => request(store.getAll()),
      put: (draft) => request(store.put(draft)),
    })
    await complete
    return result
  } catch (error) {
    try { transaction.abort() } catch { /* A failed transaction may already have closed. */ }
    throw error
  }
}

async function commitWrite(store: NoteStore, write: DraftWrite): Promise<Draft> {
  const original = await store.get(write.baseId)
  const copy = original?.revision !== write.revision ? await store.get(write.id) : undefined
  if (copy?.lastWrite === write.id) return copy
  if (original && (original.lastWrite === write.id || sameDraftContent(original, write.content))) return original
  const conflicted = !!original && original.revision !== write.revision
  const draft: Draft = !original || conflicted ? {
    ...write.content, id: conflicted ? write.id : write.baseId, revision: 1,
    createdAt: Date.now(), conflictOf: conflicted ? original!.id : undefined, lastWrite: write.id,
  } : {
    ...original, ...write.content, revision: original.revision + 1, lastWrite: write.id,
  }
  await store.put(draft)
  return draft
}

export function checkpointDraft(write: DraftWrite, next?: DraftContent) {
  try {
    const entry: DraftCheckpoint = { write, next: next ? { id: newId(), content: next } : undefined }
    localStorage.setItem(checkpointPrefix + write.id, JSON.stringify(entry))
    return write.id
  } catch { /* The normal autosave is still available if this fallback is full. */ }
}

export function clearDraftCheckpoint(id: string) {
  try { localStorage.removeItem(checkpointPrefix + id) } catch { /* An acknowledged checkpoint can be retried. */ }
}

function checkpoints(): { key: string; entry: DraftCheckpoint }[] {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(checkpointPrefix)).flatMap((key) => {
      try {
        const entry = JSON.parse(localStorage.getItem(key) ?? 'null') as DraftCheckpoint | null
        const write = entry?.write
        if (write && typeof write.id === 'string' && typeof write.baseId === 'string' && Number.isInteger(write.revision)
          && draftContent(write.content) && (!entry!.next || (typeof entry!.next.id === 'string' && draftContent(entry!.next.content)))) {
          return [{ key, entry: entry! }]
        }
      } catch { /* Leave unreadable checkpoints in place. */ }
      return []
    })
  } catch { return [] }
}

export async function openDraftStore(demo: string) {
  const legacy = legacyDrafts(demo)
  const memory = new Map(legacy.notes.map((draft) => [draft.id, draft]))
  const database = await openDatabase().catch(() => undefined)
  const use = <T>(mode: IDBTransactionMode, run: (store: NoteStore) => Promise<T>) => database
    ? withNotes(database, mode, run)
    : run({
      async get(id) { return memory.get(id) },
      async getAll() { return Array.from(memory.values()) },
      async put(draft) { memory.set(draft.id, draft) },
    })
  let active = readActive(legacy.active)
  if (database) {
    await use('readwrite', async (store) => {
      if ((await store.getAll()).length === 0) {
        for (const draft of legacy.notes) await store.put(draft)
      }
    })
    for (const { key, entry } of checkpoints()) {
      const recovered = await use('readwrite', async (store) => {
        if (entry.next) {
          const base = await store.get(entry.write.baseId)
          const copy = await store.get(entry.write.id)
          const recovered = await store.get(entry.next.id)
          const saved = [base, copy, recovered].find((draft) => draft?.lastWrite === entry.next?.id)
          if (saved) return saved
        }
        const first = await commitWrite(store, entry.write)
        return entry.next ? commitWrite(store, { ...entry.next, baseId: first.id, revision: first.revision }) : first
      }).catch(() => undefined)
      if (recovered) {
        if (active === entry.write.baseId) active = recovered.id
        try { localStorage.removeItem(key) } catch { /* An acknowledged checkpoint can be retried. */ }
      }
    }
  }

  return {
    persistent: !!database,
    active,
    list: () => use('readonly', (store) => store.getAll()),
    get: (id: string) => use('readonly', (store) => store.get(id)),
    save: (write: DraftWrite) => use('readwrite', (store) => commitWrite(store, write)),
    async create(content: DraftContent) {
      const draft: Draft = { ...content, id: newId(), revision: 1, createdAt: Date.now() }
      await use('readwrite', (store) => store.put(draft))
      return draft
    },
  }
}
