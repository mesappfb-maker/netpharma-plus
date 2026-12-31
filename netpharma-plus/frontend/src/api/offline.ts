export type QueuedRequest = {
  id: number
  dedupeKey: string
  method: 'POST' | 'PATCH' | 'PUT'
  path: string
  body: unknown
  branchId: number | null
  label: string
  createdAt: string
  attempts: number
  lastError: string
}

const DB_NAME = 'netpharma-plus'
const STORE = 'outbox'
/** Lectures conservées pour continuer à encaisser quand le serveur ne répond plus. */
const READS = 'reads'

type Listener = (pending: QueuedRequest[]) => void

let dbPromise: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 2)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true })
          store.createIndex('dedupeKey', 'dedupeKey', { unique: false })
        }
        if (!db.objectStoreNames.contains(READS)) db.createObjectStore(READS, { keyPath: 'key' })
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }
  return dbPromise
}

const at = <T,>(store: string, mode: IDBTransactionMode, run: (object: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
  open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(store, mode)
        const request = run(transaction.objectStore(store))
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      }),
  )

const tx = <T,>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
  at(STORE, mode, run)

class Outbox {
  private listeners = new Set<Listener>()
  private cache: QueuedRequest[] = []

  async init(): Promise<void> {
    await this.healLegacyKeys()
    this.cache = await this.all()
    this.emit()
  }

  /** Les versions antérieures rangeaient les lignes sous la clé 0 : elles sont réémises proprement. */
  private async healLegacyKeys(): Promise<void> {
    const rows = await this.all()
    const broken = rows.filter((row) => row.id === 0)
    if (broken.length === 0) return
    await tx('readwrite', (store) => store.delete(0) as IDBRequest<undefined>)
    for (const row of broken) {
      const { id: _legacy, ...rest } = row
      await tx('readwrite', (store) => store.add(rest))
    }
  }

  all(): Promise<QueuedRequest[]> {
    return tx<QueuedRequest[]>('readonly', (store) => store.getAll() as IDBRequest<QueuedRequest[]>)
  }

  /** Une écriture est déjà connue par sa clé d'idempotence : pas besoin de la rémettre en file. */
  async has(key: string): Promise<boolean> {
    if (this.cache.some((row) => row.dedupeKey === key)) return true
    const found = await tx('readonly', (store) => store.index('dedupeKey').get(key) as IDBRequest<QueuedRequest | undefined>)
    return Boolean(found)
  }

  get pending(): number {
    return this.cache.length
  }

  async push(row: Omit<QueuedRequest, 'id' | 'createdAt' | 'attempts' | 'lastError'>): Promise<QueuedRequest> {
    const existing = this.cache.find((item) => item.dedupeKey === row.dedupeKey)
    if (existing) return existing
    // Sans la clé « id » dans l'objet ajouté, IndexedDB l'auto-incrémente ; avec id: 0 il rangeait la
    // ligne sous la clé 0, que drop(0) ne supprimait jamais : la vente partait au serveur mais
    // restait en file pour toujours.
    const createdAt = new Date().toISOString()
    const draft: Omit<QueuedRequest, 'id'> = { ...row, createdAt, attempts: 0, lastError: '' }
    const id = Number(await tx<IDBValidKey>('readwrite', (store) => store.add(draft)))
    const record: QueuedRequest = { ...draft, id }
    this.cache = [...this.cache, record]
    this.emit()
    return record
  }

  async drop(id: number): Promise<void> {
    await tx('readwrite', (store) => store.delete(id))
    this.cache = this.cache.filter((row) => row.id !== id)
    this.emit()
  }

  async markFailed(row: QueuedRequest, message: string): Promise<void> {
    const updated = { ...row, attempts: row.attempts + 1, lastError: message }
    await tx('readwrite', (store) => store.put(updated))
    this.cache = this.cache.map((item) => (item.id === row.id ? updated : item))
    this.emit()
  }

  /** Remet le compteur d'essais à zéro : le gérant a corrigé la cause et veut rejouer l'écriture. */
  async resetAttempts(row: QueuedRequest): Promise<void> {
    const updated = { ...row, attempts: 0, lastError: '' }
    await tx('readwrite', (store) => store.put(updated))
    this.cache = this.cache.map((item) => (item.id === row.id ? updated : item))
    this.emit()
  }

  async clear(): Promise<void> {
    await tx('readwrite', (store) => store.clear())
    this.cache = []
    this.emit()
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    listener(this.cache)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this.cache)
  }
}

export const outbox = new Outbox()

type CachedRead = { key: string; body: unknown; savedAt: string }

/**
 * Le service worker ne couvre que les appels faits sur la propre origine de l'app : dans le .exe,
 * la caisse est servie par `tauri://localhost` et parle à `http://127.0.0.1:8000`, donc aucune
 * lecture ne passerait par son cache. Ces quelques-unes sont rejouées depuis IndexedDB.
 */
const CACHED_READS = ['/products/', '/categories/', '/variants/', '/stocks/', '/customers/', '/cash-sessions/', '/settings/']

export function cacheableRead(path: string): boolean {
  return CACHED_READS.some((prefix) => path.startsWith(prefix))
}

export const readCache = {
  async load(key: string): Promise<unknown | undefined> {
    const row = await at<CachedRead | undefined>(READS, 'readonly', (store) => store.get(key) as IDBRequest<CachedRead | undefined>)
    return row?.body
  },
  async save(key: string, body: unknown): Promise<void> {
    const row: CachedRead = { key, body, savedAt: new Date().toISOString() }
    await at(READS, 'readwrite', (store) => store.put(row) as IDBRequest<unknown>)
  },
  async clear(): Promise<void> {
    await at(READS, 'readwrite', (store) => store.clear() as IDBRequest<unknown>)
  },
}
