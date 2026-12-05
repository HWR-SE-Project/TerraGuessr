import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from './store'
import type { StorageAdapter } from './store'

afterEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('createStore', () => {
  it('returns the initial value and updates immutably', () => {
    const store = createStore(0)
    expect(store.get()).toBe(0)
    store.set(1)
    expect(store.get()).toBe(1)
  })

  it('supports functional updates', () => {
    const store = createStore<number[]>([])
    store.set((prev) => [...prev, 1])
    store.set((prev) => [...prev, 2])
    expect(store.get()).toEqual([1, 2])
  })

  it('skips identical values', () => {
    const store = createStore('a')
    let notifications = 0
    store.subscribe(() => notifications++)
    store.set('a')
    expect(notifications).toBe(0)
  })

  it('notifies subscribers and allows unsubscription', () => {
    const store = createStore(0)
    let notifications = 0
    const unsubscribe = store.subscribe(() => notifications++)
    store.set(1)
    store.set(2)
    unsubscribe()
    store.set(3)
    expect(notifications).toBe(2)
  })
})

describe('createStore persistence & cross-tab sync', () => {
  it('hydrates initial state from storage and persists updates (removing key when serialized to null)', () => {
    const key = 'test.store.hydrate.v1'
    localStorage.setItem(key, JSON.stringify({ count: 7 }))

    const store = createStore<{ count: number } | null>(null, {
      persist: { key },
    })

    expect(store.get()).toEqual({ count: 7 })

    store.set({ count: 8 })
    expect(localStorage.getItem(key)).toBe(JSON.stringify({ count: 8 }))

    // Default serializer removes the key on null.
    store.set(null)
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('supports sessionStorage, custom serializer returning null, and persist: false overrides', () => {
    const key = 'test.store.session.v1'
    const store = createStore('default', {
      persist: {
        key,
        storage: 'session',
        serialize: (value) => (value === 'default' ? null : JSON.stringify(value)),
      },
    })

    store.set('custom')
    expect(sessionStorage.getItem(key)).toBe('"custom"')
    expect(localStorage.getItem(key)).toBeNull()

    // In-memory override does not touch storage.
    store.set('ephemeral', { persist: false })
    expect(store.get()).toBe('ephemeral')
    expect(sessionStorage.getItem(key)).toBe('"custom"')

    // Custom serializer returning null removes the key.
    store.set('default')
    expect(sessionStorage.getItem(key)).toBeNull()
  })

  it('falls back gracefully on corrupted JSON, rejected deserialization, and throwing storage adapters', () => {
    const key = 'test.store.corrupt.v1'
    localStorage.setItem(key, '{not-valid-json')

    const corruptStore = createStore({ theme: 'dark' }, {
      persist: { key },
    })
    expect(corruptStore.get()).toEqual({ theme: 'dark' })

    localStorage.setItem(key, JSON.stringify({ theme: 123 }))
    const validatedStore = createStore({ theme: 'dark' }, {
      persist: {
        key,
        deserialize: (raw) => {
          const parsed = JSON.parse(raw) as { theme?: unknown }
          return typeof parsed.theme === 'string' ? { theme: parsed.theme } : undefined
        },
      },
    })
    expect(validatedStore.get()).toEqual({ theme: 'dark' })

    const throwingAdapter: StorageAdapter = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {
        throw new Error('SecurityError')
      },
    }
    const resilient = createStore('fallback', {
      persist: { key: 'blocked', storage: throwingAdapter },
    })
    expect(resilient.get()).toBe('fallback')
    expect(() => resilient.set('updated')).not.toThrow()
    expect(resilient.get()).toBe('updated')
  })

  it('syncs across tabs via StorageEvent without writing back and ignores unrelated keys', () => {
    const key = 'test.store.sync.v1'
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
    const removeItemSpy = vi.spyOn(Storage.prototype, 'removeItem')

    const store = createStore<{ name: string } | null>(null, {
      persist: { key, syncTabs: true },
    })
    const listener = vi.fn()
    store.subscribe(listener)

    // Unrelated key is ignored.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'test.store.other.v1',
        newValue: JSON.stringify({ name: 'Other' }),
      }),
    )
    expect(store.get()).toBeNull()
    expect(listener).not.toHaveBeenCalled()

    // Matching key updates memory and notifies subscribers without writing back.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key,
        newValue: JSON.stringify({ name: 'Alice' }),
      }),
    )
    expect(store.get()).toEqual({ name: 'Alice' })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(setItemSpy).not.toHaveBeenCalled()
    expect(removeItemSpy).not.toHaveBeenCalled()

    // Key removal in another tab resets to initial without writing back.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key,
        newValue: null,
      }),
    )
    expect(store.get()).toBeNull()
    expect(listener).toHaveBeenCalledTimes(2)
    expect(setItemSpy).not.toHaveBeenCalled()
    expect(removeItemSpy).not.toHaveBeenCalled()
  })

  it('re-hydrates from storage on hydrate() without writing back', () => {
    const key = 'test.store.rehydrate.v1'
    const store = createStore('initial', { persist: { key } })
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
    const listener = vi.fn()
    store.subscribe(listener)

    localStorage.setItem(key, JSON.stringify('external'))
    setItemSpy.mockClear()

    expect(store.hydrate()).toBe('external')
    expect(store.get()).toBe('external')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(setItemSpy).not.toHaveBeenCalled()
  })
})
