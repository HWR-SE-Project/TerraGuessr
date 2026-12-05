import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../services'
import type { ConditionalResponse } from '../../services'
import { apiFetch, apiFetchConditional } from '../../services/http/client'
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

  it('sends If-None-Match and skips redundant state updates/re-renders on HTTP 304 Not Modified', async () => {
    vi.useFakeTimers()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ round: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: 'W/"v1"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: { etag: 'W/"v1"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ round: 2 }), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: 'W/"v2"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 304,
          headers: { etag: 'W/"v2"' },
        }),
      )

    const read = (code: string, token: string, signal: AbortSignal, etag: string | null) =>
      apiFetchConditional<{ round: number }>(`/lobbies/${code}/match`, { lobbyToken: token, signal, etag })

    let renderCount = 0
    const { result } = renderHook(() => {
      renderCount += 1
      return useLobbyPolling(session, read, 1000)
    })

    const sentIfNoneMatch = (callIndex: number) =>
      (fetchSpy.mock.calls[callIndex]?.[1]?.headers as Record<string, string> | undefined)?.['If-None-Match']

    // First poll: no If-None-Match header -> 200 OK with ETag W/"v1".
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(sentIfNoneMatch(0)).toBeUndefined()
    expect(result.current.data).toEqual({ round: 1 })
    expect(result.current.error).toBeNull()

    const rendersAfterFirstPoll = renderCount

    // Second poll: sends If-None-Match: W/"v1" -> 304 Not Modified -> no JSON error, no re-render.
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(sentIfNoneMatch(1)).toBe('W/"v1"')
    expect(result.current.data).toEqual({ round: 1 })
    expect(result.current.error).toBeNull()
    expect(renderCount).toBe(rendersAfterFirstPoll)

    // Third poll: server state changed -> 200 OK with ETag W/"v2".
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(fetchSpy).toHaveBeenCalledTimes(3)
    expect(sentIfNoneMatch(2)).toBe('W/"v1"')
    expect(result.current.data).toEqual({ round: 2 })

    // Fourth poll: sends updated ETag W/"v2".
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(fetchSpy).toHaveBeenCalledTimes(4)
    expect(sentIfNoneMatch(3)).toBe('W/"v2"')
  })

  it('treats HTTP 304 as recovery that clears previous error and resets backoff cadence', async () => {
    vi.useFakeTimers()
    const read = vi.fn<
      (_code: string, _token: string, _signal: AbortSignal, _etag: string | null) => Promise<ConditionalResponse<string>>
    >()
      .mockResolvedValueOnce({ notModified: false, data: 'state-1', etag: 'W/"v1"' })
      .mockRejectedValueOnce(new ApiError('RATE_LIMITED', 'Too many requests', 429, undefined, 4))
      .mockResolvedValueOnce({ notModified: true, etag: 'W/"v1"' })
      .mockResolvedValueOnce({ notModified: true, etag: 'W/"v1"' })

    const { result } = renderHook(() => useLobbyPolling(session, read, 1000))

    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current.data).toBe('state-1')

    // Poll 2 hits 429 with Retry-After: 4s.
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(result.current.error).toBeInstanceOf(ApiError)

    await act(async () => { await vi.advanceTimersByTimeAsync(3999) })
    expect(read).toHaveBeenCalledTimes(2)

    // Poll 3 after 4s sends W/"v1" and gets 304 -> clears error, keeps data, restores 1s interval.
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(read).toHaveBeenCalledTimes(3)
    expect(read.mock.calls[2]![3]).toBe('W/"v1"')
    expect(result.current.data).toBe('state-1')
    expect(result.current.error).toBeNull()

    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('resets the stored ETag on update(), session switch, and polling mode change', async () => {
    vi.useFakeTimers()
    const readA = vi.fn<
      (_code: string, _token: string, _signal: AbortSignal, _etag: string | null) => Promise<ConditionalResponse<string>>
    >()
      .mockResolvedValueOnce({ notModified: false, data: 'lobby-a-1', etag: 'W/"a1"' })
      .mockResolvedValueOnce({ notModified: false, data: 'lobby-a-2', etag: 'W/"a2"' })
      .mockResolvedValueOnce({ notModified: false, data: 'lobby-b-1', etag: 'W/"b1"' })

    const readB = vi.fn<
      (_code: string, _token: string, _signal: AbortSignal, _etag: string | null) => Promise<ConditionalResponse<string>>
    >()
      .mockResolvedValueOnce({ notModified: false, data: 'match-b-1', etag: 'W/"m1"' })

    const { result, rerender } = renderHook(
      ({ activeSession, activeRead }) => useLobbyPolling(activeSession, activeRead, 1000),
      { initialProps: { activeSession: session, activeRead: readA } },
    )

    // First poll gets ETag W/"a1".
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(readA.mock.calls[0]![3]).toBeNull()
    expect(result.current.data).toBe('lobby-a-1')

    // Local mutation via update() clears the ETag so next poll fetches fresh state.
    act(() => result.current.update(() => 'optimistic'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(readA.mock.calls[1]![3]).toBeNull()
    expect(result.current.data).toBe('lobby-a-2')

    // Switching lobby session clears the ETag.
    const nextSession = { code: 'XYZ789', token: 'other-token', isHost: true }
    rerender({ activeSession: nextSession, activeRead: readA })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(readA.mock.calls[2]![3]).toBeNull()
    expect(result.current.data).toBe('lobby-b-1')

    // Switching polling reader/mode clears the ETag.
    rerender({ activeSession: nextSession, activeRead: readB })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(readB.mock.calls[0]![3]).toBeNull()
    expect(result.current.data).toBe('match-b-1')
  })
})
