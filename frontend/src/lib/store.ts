import { useSyncExternalStore } from 'react'

// A tiny external store — no state-management framework needed. Each module
// holds a single mutable value and a listener set; components subscribe with
// useSyncExternalStore so updates stay consistent and React-friendly.

export interface StorageAdapter {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

export interface StorePersistOptions<T> {
  key: string
  /** Storage backend or custom adapter (defaults to `'local'`). */
  storage?: 'local' | 'session' | StorageAdapter
  /**
   * Parse and validate a raw stored value. Return `undefined` to discard
   * invalid/corrupted data and fall back to `initial`. Defaults to `JSON.parse`.
   */
  deserialize?: (raw: string) => T | undefined
  /**
   * Serialize state for persistence. Return `null` to remove the key from
   * storage. Defaults to removing on `null`/`undefined` and `JSON.stringify` otherwise.
   */
  serialize?: (value: T) => string | null
  /**
   * Listen to `window` `storage` events for `key` (when backed by `localStorage`)
   * and update in-memory state + notify subscribers without writing back.
   */
  syncTabs?: boolean
}

export interface CreateStoreOptions<T> {
  persist?: StorePersistOptions<T>
}

export interface StoreSetOptions {
  /** Set to `false` to update in-memory state without writing to persistence. */
  persist?: boolean
}

export interface Store<T> {
  get: () => T
  set: (next: T | ((prev: T) => T), options?: StoreSetOptions) => void
  subscribe: (listener: () => void) => () => void
  /** Re-read persisted state from storage without writing back. */
  hydrate: () => T
}

function resolveStorage(backend: 'local' | 'session' | StorageAdapter = 'local'): StorageAdapter | null {
  if (typeof backend !== 'string') return backend
  if (typeof window === 'undefined') return null
  try {
    return backend === 'session' ? window.sessionStorage : window.localStorage
  } catch {
    return null
  }
}

function defaultDeserialize<T>(raw: string): T | undefined {
  return JSON.parse(raw) as T
}

function defaultSerialize<T>(value: T): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value)
}

export function createStore<T>(initial: T, options?: CreateStoreOptions<T>): Store<T> {
  const persist = options?.persist
  const deserialize = persist?.deserialize ?? defaultDeserialize<T>
  const serialize = persist?.serialize ?? defaultSerialize<T>

  function parseRaw(raw: string | null): T {
    if (raw === null) return initial
    try {
      const parsed = deserialize(raw)
      return parsed === undefined ? initial : parsed
    } catch {
      return initial
    }
  }

  function readFromStorage(): T {
    if (!persist) return initial
    const storage = resolveStorage(persist.storage)
    if (!storage) return initial
    try {
      return parseRaw(storage.getItem(persist.key))
    } catch {
      return initial
    }
  }

  function writeToStorage(next: T): void {
    if (!persist) return
    const storage = resolveStorage(persist.storage)
    if (!storage) return
    try {
      const serialized = serialize(next)
      if (serialized === null) {
        storage.removeItem(persist.key)
      } else {
        storage.setItem(persist.key, serialized)
      }
    } catch {
      /* ignore quota / privacy mode errors */
    }
  }

  let value = readFromStorage()
  const listeners = new Set<() => void>()

  function apply(next: T): boolean {
    if (Object.is(next, value)) return false
    value = next
    listeners.forEach((listener) => listener())
    return true
  }

  const usesLocalStorage = persist && (persist.storage === undefined || persist.storage === 'local')
  if (persist?.syncTabs && usesLocalStorage && typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (event.key !== null && event.key !== persist.key) return
      if (event.storageArea && event.storageArea !== resolveStorage('local')) return
      apply(parseRaw(event.newValue))
    })
  }

  return {
    get: () => value,
    set(next, setOptions) {
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(value) : next
      if (!apply(resolved)) return
      if (setOptions?.persist !== false) {
        writeToStorage(resolved)
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    hydrate() {
      const next = readFromStorage()
      apply(next)
      return value
    },
  }
}

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get)
}
