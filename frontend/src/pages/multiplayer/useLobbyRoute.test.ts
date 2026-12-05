import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../services'
import { apiFetch } from '../../services/http/client'
import { nextPollDelayMs, useLobbyPolling } from './useLobbyRoute'

const session = { code: 'ABC123', token: 'test-token', isHost: false }

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('lobby polling', () => {
  it('keeps a single poll in flight and aborts it when leaving the page', async () => {
    vi.useFakeTimers()
    const read = vi.fn((_code: string, _token: string, _signal: AbortSignal) => new Promise<string>(() => {}))
    const { result, unmount } = renderHook(() => useLobbyPolling(session, read, 1000))
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(read).toHaveBeenCalledTimes(1)

    const [, , signal] = read.mock.calls[0]!
    unmount()
    expect(signal.aborted).toBe(true)
    await result.current.refresh()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('prevents an earlier read from overwriting an acknowledged action', async () => {
    let resolvePoll!: (value: string) => void
    const read = vi.fn((_code: string, _token: string, _signal: AbortSignal) => new Promise<string>((resolve) => { resolvePoll = resolve }))
    const { result } = renderHook(() => useLobbyPolling(session, read, 1000))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    act(() => result.current.update(() => 'action result'))
    await act(async () => { resolvePoll('outdated read') })

    expect(read.mock.calls[0]![2].aborted).toBe(true)
    expect(result.current.data).toBe('action result')
  })

  it('resumes polling after update() aborts an in-flight read', async () => {
    vi.useFakeTimers()
    let call = 0
    const read = vi.fn((_code: string, _token: string, _signal: AbortSignal) => {
      call += 1
      return call === 1 ? new Promise<string>(() => {}) : Promise.resolve('fresh state')
    })
    const { result } = renderHook(() => useLobbyPolling(session, read, 1000))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(read).toHaveBeenCalledTimes(1)

    act(() => result.current.update(() => 'optimistic'))
    expect(result.current.data).toBe('optimistic')

    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(result.current.data).toBe('fresh state')
  })

  it('backs off on HTTP 429 respecting Retry-After and recovers to normal cadence on success', async () => {
    vi.useFakeTimers()
    const read = vi.fn<(_code: string, _token: string, _signal: AbortSignal) => Promise<string>>()
      .mockRejectedValueOnce(new ApiError('RATE_LIMITED', 'Too many requests', 429, undefined, 5))
      .mockResolvedValueOnce('recovered')
      .mockResolvedValueOnce('steady')

    const { result } = renderHook(() => useLobbyPolling(session, read, 1000))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(read).toHaveBeenCalledTimes(1)
    expect(result.current.error).toBeInstanceOf(ApiError)

    // Must not fire at normal 1s cadence during the 5s Retry-After window.
    await act(async () => { await vi.advanceTimersByTimeAsync(4999) })
    expect(read).toHaveBeenCalledTimes(1)

    // Fires once Retry-After elapses and recovers.
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(result.current.data).toBe('recovered')
    expect(result.current.error).toBeNull()

    // Normal 1s interval resumes immediately after recovery.
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(read).toHaveBeenCalledTimes(3)
    expect(result.current.data).toBe('steady')
  })

  it('applies bounded exponential backoff on HTTP 429 without Retry-After and clamps Retry-After bounds', async () => {
    vi.useFakeTimers()
    const rateLimited = new ApiError('RATE_LIMITED', 'Too many requests', 429)
    const read = vi.fn<(_code: string, _token: string, _signal: AbortSignal) => Promise<string>>()
      .mockRejectedValueOnce(rateLimited)
      .mockRejectedValueOnce(rateLimited)
      .mockRejectedValueOnce(rateLimited)
      .mockRejectedValueOnce(rateLimited)
      .mockRejectedValueOnce(rateLimited)
      .mockResolvedValueOnce('ok')

    const { result } = renderHook(() => useLobbyPolling(session, read, 1000))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(read).toHaveBeenCalledTimes(1)

    // Exponential schedule: 2s, 4s, 8s, 16s, capped at 30s.
    for (const [index, expectedDelay] of [2000, 4000, 8000, 16000, 30000].entries()) {
      await act(async () => { await vi.advanceTimersByTimeAsync(expectedDelay - 1) })
      expect(read).toHaveBeenCalledTimes(index + 1)
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(read).toHaveBeenCalledTimes(index + 2)
    }

    expect(result.current.data).toBe('ok')
    expect(result.current.error).toBeNull()

    // Pure delay bounds checks for extreme Retry-After headers.
    expect(nextPollDelayMs(new ApiError('RATE_LIMITED', 'Too many requests', 429, undefined, 3600), 1000, 1)).toBe(60_000)
    expect(nextPollDelayMs(new ApiError('RATE_LIMITED', 'Too many requests', 429, undefined, 1), 1500, 1)).toBe(1500)
  })

  it('backs off gently on transient 5xx responses and resets to normal interval on recovery', async () => {
    vi.useFakeTimers()
    const read = vi.fn<(_code: string, _token: string, _signal: AbortSignal) => Promise<string>>()
      .mockResolvedValueOnce('initial')
      .mockRejectedValueOnce(new ApiError('SERVICE_UNAVAILABLE', 'Service unavailable', 503))
      .mockRejectedValueOnce(new ApiError('HTTP_502', 'Bad Gateway', 502))
      .mockResolvedValueOnce('recovered')
      .mockResolvedValueOnce('normal')

    const { result } = renderHook(() => useLobbyPolling(session, read, 1000))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(read).toHaveBeenCalledTimes(1)
    expect(result.current.data).toBe('initial')

    // Normal poll after 1s hits 503 -> backs off to 2s (not 1s), keeping previous data.
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(result.current.data).toBe('initial')
    expect(result.current.error).toBeInstanceOf(ApiError)

    await act(async () => { await vi.advanceTimersByTimeAsync(1999) })
    expect(read).toHaveBeenCalledTimes(2)

    // Retry after 2s hits 502 -> backs off further to 4s.
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(read).toHaveBeenCalledTimes(3)

    await act(async () => { await vi.advanceTimersByTimeAsync(3999) })
    expect(read).toHaveBeenCalledTimes(3)

    // Retry after 4s succeeds -> resets error and restores 1s cadence.
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(read).toHaveBeenCalledTimes(4)
    expect(result.current.data).toBe('recovered')
    expect(result.current.error).toBeNull()

    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(read).toHaveBeenCalledTimes(5)
    expect(result.current.data).toBe('normal')
  })

  it('respects HTTP Retry-After header parsed through apiFetch on 429 responses', async () => {
    vi.useFakeTimers()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } }),
          {
            status: 429,
            headers: {
              'content-type': 'application/json',
              'retry-after': '4',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )

    const read = (code: string, token: string, signal: AbortSignal) =>
      apiFetch<{ ok: boolean }>(`/lobbies/${code}/match`, { lobbyToken: token, signal })

    const { result } = renderHook(() => useLobbyPolling(session, read, 1000))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(result.current.error).toBeInstanceOf(ApiError)
    expect((result.current.error as ApiError).retryAfterSeconds).toBe(4)

    await act(async () => { await vi.advanceTimersByTimeAsync(3999) })
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(result.current.data).toEqual({ ok: true })
    expect(result.current.error).toBeNull()
  })
})
