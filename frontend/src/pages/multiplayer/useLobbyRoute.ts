import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, ApiError } from '../../services'
import type { ConditionalResponse } from '../../services'
import { clearLobbySession, useLobbySession } from '../../state/lobby'
import type { LobbySession } from '../../state/lobby'

export function useLobbyRoute() {
  const { code: rawCode = '' } = useParams()
  const navigate = useNavigate()
  const storedSession = useLobbySession()
  const code = rawCode.toUpperCase()
  const session = storedSession?.code === code ? storedSession : null
  const [leaving, setLeaving] = useState(false)
  const leavePending = useRef(false)
  const activeRoute = useRef(false)

  useEffect(() => {
    if (!session) navigate('/multiplayer', { replace: true })
    activeRoute.current = Boolean(session)
    return () => { activeRoute.current = false }
  }, [navigate, session])

  const openMatch = useCallback(() => {
    if (activeRoute.current && !leavePending.current) navigate(`/lobby/${code}/play`, { replace: true })
  }, [code, navigate])

  const openWaitingRoom = useCallback(() => {
    if (activeRoute.current && !leavePending.current) navigate(`/lobby/${code}`, { replace: true })
  }, [code, navigate])

  async function leave() {
    if (!session || leavePending.current) return
    leavePending.current = true
    setLeaving(true)
    try {
      await api.lobby.leave(session.code, session.token)
    } catch {
      // Leaving locally also works when the connection is already gone.
    } finally {
      if (clearLobbySession(session)) navigate('/multiplayer')
      leavePending.current = false
      setLeaving(false)
    }
  }

  return { code, session, leaving, leave, openMatch, openWaitingRoom }
}

const MAX_POLL_BACKOFF_MS = 30_000
const MAX_POLL_RETRY_AFTER_MS = 60_000

function isBackoffPollError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return error.status === 0 || error.status === 429 || (error.status >= 500 && error.status < 600)
}

/**
 * Compute the delay before the next lobby poll after an error.
 * Respects `Retry-After` on 429/503 (clamped to `[intervalMs, 60s]`), applies
 * bounded exponential backoff on 429 without `Retry-After`, transient 5xx, and
 * network errors, and keeps `intervalMs` otherwise.
 */
export function nextPollDelayMs(error: unknown, intervalMs: number, consecutiveFailures: number): number {
  if (!(error instanceof ApiError)) return intervalMs
  if (
    (error.status === 429 || error.status === 503) &&
    error.retryAfterSeconds !== undefined &&
    Number.isFinite(error.retryAfterSeconds) &&
    error.retryAfterSeconds > 0
  ) {
    const retryAfterMs = Math.ceil(error.retryAfterSeconds * 1000)
    return Math.min(MAX_POLL_RETRY_AFTER_MS, Math.max(intervalMs, retryAfterMs))
  }
  if (isBackoffPollError(error)) {
    const exponent = Math.min(Math.max(1, consecutiveFailures), 10)
    return Math.min(MAX_POLL_BACKOFF_MS, intervalMs * 2 ** exponent)
  }
  return intervalMs
}

type LobbySnapshot<T> = { session: LobbySession; data: T | null; error: unknown }

function isConditionalResponse<T>(value: ConditionalResponse<T> | T): value is ConditionalResponse<T> {
  return typeof value === 'object' && value !== null && 'notModified' in value
}

/** Both views share one polling lifecycle. Mutations invalidate earlier reads. */
export function useLobbyPolling<T>(
  session: LobbySession | null,
  read: (
    code: string,
    token: string,
    signal: AbortSignal,
    etag: string | null,
  ) => Promise<ConditionalResponse<T> | T>,
  intervalMs: number,
  enabled = true,
) {
  const [snapshot, setSnapshot] = useState<LobbySnapshot<T> | null>(null)
  const inFlight = useRef<AbortController | null>(null)
  const activeSession = useRef<LobbySession | null>(null)
  const nextTimer = useRef<number | null>(null)
  const consecutiveFailures = useRef(0)
  const etagRef = useRef<string | null>(null)
  const hasErrorRef = useRef(false)
  const refreshRef = useRef<() => Promise<void>>(async () => {})

  const clearScheduledPoll = useCallback(() => {
    if (nextTimer.current !== null) {
      window.clearTimeout(nextTimer.current)
      nextTimer.current = null
    }
  }, [])

  const schedulePoll = useCallback((delayMs: number) => {
    clearScheduledPoll()
    if (!session || activeSession.current !== session) return
    nextTimer.current = window.setTimeout(() => {
      nextTimer.current = null
      void refreshRef.current()
    }, delayMs)
  }, [clearScheduledPoll, session])

  const refresh = useCallback(async () => {
    if (!session || activeSession.current !== session || inFlight.current) return
    clearScheduledPoll()
    const controller = new AbortController()
    inFlight.current = controller
    let nextDelay = intervalMs
    try {
      const response = await read(session.code, session.token, controller.signal, etagRef.current)
      if (!controller.signal.aborted) {
        consecutiveFailures.current = 0
        if (isConditionalResponse(response)) {
          if (response.notModified) {
            if (response.etag !== null) etagRef.current = response.etag
            if (hasErrorRef.current) {
              hasErrorRef.current = false
              setSnapshot((previous) => ({
                session,
                data: previous?.session === session ? previous.data : null,
                error: null,
              }))
            }
          } else {
            etagRef.current = response.etag
            hasErrorRef.current = false
            setSnapshot({ session, data: response.data, error: null })
          }
        } else {
          etagRef.current = null
          hasErrorRef.current = false
          setSnapshot({ session, data: response, error: null })
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        if (isBackoffPollError(error)) {
          consecutiveFailures.current += 1
        } else {
          consecutiveFailures.current = 0
        }
        hasErrorRef.current = true
        nextDelay = nextPollDelayMs(error, intervalMs, consecutiveFailures.current)
        setSnapshot((previous) => ({ session, data: previous?.session === session ? previous.data : null, error }))
      }
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null
        if (!controller.signal.aborted && activeSession.current === session) {
          schedulePoll(nextDelay)
        }
      }
    }
  }, [clearScheduledPoll, intervalMs, read, schedulePoll, session])

  useEffect(() => {
    refreshRef.current = refresh
    if (!session || !enabled) return
    activeSession.current = session
    consecutiveFailures.current = 0
    etagRef.current = null
    hasErrorRef.current = false
    schedulePoll(0)
    return () => {
      clearScheduledPoll()
      activeSession.current = null
      consecutiveFailures.current = 0
      etagRef.current = null
      hasErrorRef.current = false
      inFlight.current?.abort()
      inFlight.current = null
    }
  }, [clearScheduledPoll, enabled, intervalMs, refresh, schedulePoll, session])

  function update(change: (previous: T | null) => T | null) {
    if (!session || activeSession.current !== session) return
    inFlight.current?.abort()
    inFlight.current = null
    consecutiveFailures.current = 0
    etagRef.current = null
    hasErrorRef.current = false
    setSnapshot((previous) => ({
      session,
      data: change(previous?.session === session ? previous.data : null),
      error: null,
    }))
    schedulePoll(intervalMs)
  }

  const current = snapshot?.session === session ? snapshot : null
  return { data: current?.data ?? null, error: current?.error, refresh, update }
}
