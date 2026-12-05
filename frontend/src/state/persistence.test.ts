import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({
  getAvatar: vi.fn(),
  saveAvatar: vi.fn(),
  updatePreferences: vi.fn(),
}))

vi.mock('../services', async () => {
  const actual = await vi.importActual<typeof import('../services')>('../services')
  return { ...actual, api: { ...actual.api, auth } }
})

import { DEFAULT_AVATAR, loadAvatar, saveAvatar, updateAvatarPart, useAvatar } from './avatar'
import {
  clearGameCredentials,
  consumeInitialGameSession,
  setGameCredentials,
  useGameCredentials,
} from './game'
import { clearLobbySession, setLobbySession, useLobbySession } from './lobby'
import { hydratePreferences, updatePreference, usePreferences } from './preferences'

const AVATAR_KEY = 'terraguessr.avatar.guest.v1'
const PREFS_KEY = 'terraguessr.preferences.guest.v1'
const LOBBY_KEY = 'terraguessr.lobby.session.v1'
const SOLO_KEY = 'terraguessr.solo.session.v1'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  clearLobbySession()
  clearGameCredentials()
  vi.resetAllMocks()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  clearLobbySession()
  clearGameCredentials()
})

describe('persisted frontend state stores', () => {
  it('validates and persists guest avatar config while keeping authenticated saves out of guest storage', async () => {
    const { result } = renderHook(() => useAvatar())

    // Save guest avatar with uppercase hex & invalid color: sanitizes and persists.
    await act(async () => {
      await saveAvatar(
        {
          ...DEFAULT_AVATAR,
          hairColor: '#AABBCC',
          shirtColor: 'not-a-color',
        },
        false,
      )
    })

    expect(result.current).toEqual({
      ...DEFAULT_AVATAR,
      hairColor: '#aabbcc',
      shirtColor: null,
    })
    expect(JSON.parse(localStorage.getItem(AVATAR_KEY)!)).toEqual({
      ...DEFAULT_AVATAR,
      hairColor: '#aabbcc',
      shirtColor: null,
    })

    // Previewing a part updates memory without overwriting guest localStorage.
    act(() => updateAvatarPart('eyeColor', '#378bce'))
    expect(result.current.eyeColor).toBe('#378bce')
    expect(JSON.parse(localStorage.getItem(AVATAR_KEY)!).eyeColor).toBeNull()

    // Authenticated load/save uses the server and leaves guest localStorage untouched.
    auth.getAvatar.mockResolvedValue({
      avatarConfig: { ...DEFAULT_AVATAR, pantsColor: '#388365' },
    })
    await act(async () => {
      await loadAvatar(true)
    })
    expect(result.current.pantsColor).toBe('#388365')
    expect(JSON.parse(localStorage.getItem(AVATAR_KEY)!).hairColor).toBe('#aabbcc')

    auth.saveAvatar.mockResolvedValue({ avatarConfig: { ...DEFAULT_AVATAR, shoeColor: '#db769d' } })
    await act(async () => {
      await saveAvatar({ ...DEFAULT_AVATAR, shoeColor: '#DB769D' }, true)
    })
    expect(auth.saveAvatar).toHaveBeenCalledWith({ ...DEFAULT_AVATAR, shoeColor: '#db769d' })
    expect(JSON.parse(localStorage.getItem(AVATAR_KEY)!).hairColor).toBe('#aabbcc')

    // Corrupted guest storage falls back to defaults on guest load.
    localStorage.setItem(AVATAR_KEY, '{corrupt')
    await act(async () => {
      await loadAvatar(false)
    })
    expect(result.current).toEqual(DEFAULT_AVATAR)
  })

  it('persists guest preferences without `ready`, sanitizes corrupted storage, and lets server preferences override', async () => {
    const { result } = renderHook(() => usePreferences())

    // Corrupted guest storage falls back cleanly to defaults with ready: true.
    localStorage.setItem(PREFS_KEY, JSON.stringify({ language: 'fr', soundFxVolume: 'loud', fullscreen: 'yes' }))
    act(() => hydratePreferences(false))
    expect(result.current).toEqual({
      language: 'en',
      soundFxVolume: 70,
      musicVolume: 50,
      fullscreen: false,
      ready: true,
    })

    // Updating a preference persists to localStorage without `ready`.
    auth.updatePreferences.mockRejectedValue(new Error('guest'))
    await act(async () => {
      await updatePreference({ language: 'de', soundFxVolume: 35 })
    })
    expect(result.current).toMatchObject({ language: 'de', soundFxVolume: 35, ready: true })
    const stored = JSON.parse(localStorage.getItem(PREFS_KEY)!) as Record<string, unknown>
    expect(stored).toEqual({
      language: 'de',
      soundFxVolume: 35,
      musicVolume: 50,
      fullscreen: false,
    })
    expect('ready' in stored).toBe(false)

    // Server preferences override memory without clobbering guest localStorage.
    act(() => {
      hydratePreferences(true, {
        userId: 'user-1',
        language: 'en',
        soundFxVolume: 90,
        musicVolume: 80,
        fullscreen: true,
      })
    })
    expect(result.current).toEqual({
      language: 'en',
      soundFxVolume: 90,
      musicVolume: 80,
      fullscreen: true,
      ready: true,
    })
    expect(JSON.parse(localStorage.getItem(PREFS_KEY)!).language).toBe('de')
  })

  it('persists, clears, validates, and cross-tab syncs lobby session state', () => {
    const { result } = renderHook(() => useLobbySession())
    const session = { code: 'ABC234', token: 'tok-1', isHost: true }

    act(() => setLobbySession(session))
    expect(result.current).toEqual(session)
    expect(JSON.parse(localStorage.getItem(LOBBY_KEY)!)).toEqual(session)

    // Cross-tab removal clears in-memory session.
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: LOBBY_KEY, newValue: null }))
    })
    expect(result.current).toBeNull()

    // Cross-tab invalid shape is discarded (stays null).
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: LOBBY_KEY,
          newValue: JSON.stringify({ code: 123 }),
        }),
      )
    })
    expect(result.current).toBeNull()

    // Cross-tab valid update syncs in-memory session, and clearLobbySession removes key.
    const synced = { code: 'XYZ789', token: 'tok-2', isHost: false }
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: LOBBY_KEY,
          newValue: JSON.stringify(synced),
        }),
      )
    })
    expect(result.current).toEqual(synced)

    localStorage.setItem(LOBBY_KEY, JSON.stringify(synced))
    act(() => {
      expect(clearLobbySession(session)).toBe(false)
      expect(clearLobbySession(result.current!)).toBe(true)
    })
    expect(result.current).toBeNull()
    expect(localStorage.getItem(LOBBY_KEY)).toBeNull()
  })

  it('persists only solo credentials to sessionStorage, hydrates across reload, ignores corrupt data, and removes key on clear', async () => {
    const { result } = renderHook(() => useGameCredentials())

    act(() => {
      setGameCredentials(
        { id: 'solo-42', playerToken: 'tok-secret' },
        {
          id: 'solo-42',
          difficulty: 'medium',
          roundsTotal: 5,
          completed: false,
          totalScore: 0,
          activeRound: null,
          results: [],
        },
      )
    })

    expect(result.current).toEqual({ id: 'solo-42', playerToken: 'tok-secret' })
    expect(localStorage.getItem(SOLO_KEY)).toBeNull()
    expect(JSON.parse(sessionStorage.getItem(SOLO_KEY)!)).toEqual({
      id: 'solo-42',
      playerToken: 'tok-secret',
    })
    // Ephemeral initialSession is never written to storage.
    expect(sessionStorage.getItem(SOLO_KEY)).not.toContain('difficulty')
    expect(sessionStorage.getItem(SOLO_KEY)).not.toContain('activeRound')
    expect(consumeInitialGameSession('solo-42')?.id).toBe('solo-42')
    expect(consumeInitialGameSession('solo-42')).toBeNull()

    // Simulated page reload: re-importing module hydrates durable credentials from sessionStorage without initialSession.
    vi.resetModules()
    const reloaded = await import('./game')
    const { result: reloadedResult } = renderHook(() => reloaded.useGameCredentials())
    expect(reloadedResult.current).toEqual({ id: 'solo-42', playerToken: 'tok-secret' })
    expect(reloaded.consumeInitialGameSession('solo-42')).toBeNull()

    // Clearing removes the storage key completely.
    act(() => reloaded.clearGameCredentials())
    expect(reloadedResult.current).toBeNull()
    expect(sessionStorage.getItem(SOLO_KEY)).toBeNull()

    // Corrupted / invalid shapes fall back safely to null on reload.
    for (const bad of ['{corrupt', '[]', JSON.stringify({ id: '', playerToken: 'tok' }), JSON.stringify({ id: 'solo-1', playerToken: 123 })]) {
      sessionStorage.setItem(SOLO_KEY, bad)
      vi.resetModules()
      const fresh = await import('./game')
      const { result: freshResult } = renderHook(() => fresh.useGameCredentials())
      expect(freshResult.current).toBeNull()
    }
  })
})
