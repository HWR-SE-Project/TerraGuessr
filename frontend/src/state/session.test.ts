import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../services/http/client'

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  logout: vi.fn(),
}))

vi.mock('../services', async () => {
  const actual = await vi.importActual<typeof import('../services')>('../services')
  return { ...actual, api: { ...actual.api, auth } }
})

import { clearSession, initSession, setUser, signOut, useSession } from './session'
import { clearGameCredentials, setGameCredentials, useGameCredentials } from './game'
import { act, cleanup, renderHook } from '@testing-library/react'

const SOLO_KEY = 'terraguessr.solo.session.v1'

beforeEach(() => {
  sessionStorage.clear()
  clearGameCredentials()
  vi.resetAllMocks()
})

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  clearGameCredentials()
})

describe('initSession resilience', () => {
  it('keeps an existing authenticated session on transient 5xx / cold-start errors', async () => {
    setUser({
      id: 'u1',
      email: 'player@example.test',
      displayName: 'Explorer',
      emailVerifiedAt: '2026-11-25T00:00:00Z',
      createdAt: '2026-11-25T00:00:00Z',
    })
    auth.getSession.mockRejectedValue(new ApiError('HTTP_504', 'Gateway Timeout', 504))

    await initSession({ retries: 1, retryDelayMs: 1 })

    const { result } = renderHook(() => useSession())
    expect(result.current.status).toBe('authed')
    expect(result.current.user?.id).toBe('u1')
    expect(auth.getSession).toHaveBeenCalledTimes(2)
  })

  it('recovers when a transient 503 succeeds on retry', async () => {
    auth.getSession
      .mockRejectedValueOnce(new ApiError('HTTP_503', 'Service Unavailable', 503))
      .mockResolvedValueOnce({
        user: {
          id: 'u2',
          email: 'retry@example.test',
          displayName: 'Recovered',
          emailVerifiedAt: '2026-11-25T00:00:00Z',
          createdAt: '2026-11-25T00:00:00Z',
        },
        preferences: null,
      })

    await initSession({ retries: 2, retryDelayMs: 1 })

    const { result } = renderHook(() => useSession())
    expect(result.current.status).toBe('authed')
    expect(result.current.user?.displayName).toBe('Recovered')
  })

  it('clears persisted solo credentials on signOut and clearSession, and when auth drops from authed to guest', async () => {
    setUser({
      id: 'u-auth',
      email: 'player@example.test',
      displayName: 'Explorer',
      emailVerifiedAt: '2026-11-25T00:00:00Z',
      createdAt: '2026-11-25T00:00:00Z',
    })
    setGameCredentials({ id: 'solo-authed-1', playerToken: 'tok-authed-1' })
    expect(sessionStorage.getItem(SOLO_KEY)).not.toBeNull()

    auth.logout.mockResolvedValue(undefined)
    await signOut()

    const { result: creds } = renderHook(() => useGameCredentials())
    expect(creds.current).toBeNull()
    expect(sessionStorage.getItem(SOLO_KEY)).toBeNull()

    // Also cleared when transitioning from authed -> guest during initSession
    act(() => {
      setUser({
        id: 'u-auth',
        email: 'player@example.test',
        displayName: 'Explorer',
        emailVerifiedAt: '2026-11-25T00:00:00Z',
        createdAt: '2026-11-25T00:00:00Z',
      })
      setGameCredentials({ id: 'solo-authed-2', playerToken: 'tok-authed-2' })
    })
    auth.getSession.mockResolvedValueOnce({ user: null, preferences: null })

    await act(async () => {
      await initSession({ retries: 0 })
    })

    expect(creds.current).toBeNull()
    expect(sessionStorage.getItem(SOLO_KEY)).toBeNull()

    // Clearing session directly (e.g. account deletion) also removes solo credentials.
    act(() => {
      setGameCredentials({ id: 'solo-authed-3', playerToken: 'tok-authed-3' })
      clearSession()
    })
    expect(creds.current).toBeNull()
    expect(sessionStorage.getItem(SOLO_KEY)).toBeNull()
  })

  it('preserves guest solo credentials when initSession resolves to guest during boot', async () => {
    clearSession()
    setGameCredentials({ id: 'solo-guest', playerToken: 'tok-guest' })
    auth.getSession.mockResolvedValueOnce({ user: null, preferences: null })

    await initSession({ retries: 0 })

    const { result: creds } = renderHook(() => useGameCredentials())
    expect(creds.current).toEqual({ id: 'solo-guest', playerToken: 'tok-guest' })
    expect(sessionStorage.getItem(SOLO_KEY)).not.toBeNull()
  })
})
