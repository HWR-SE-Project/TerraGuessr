import { createStore, useStore } from '../lib/store'
import type { SoloCredentials, SoloSession } from '../lib/contracts'

// Holds the active singleplayer game's credentials across page reloads in
// sessionStorage (scoped to the current tab so two open tabs never overwrite
// each other), plus an ephemeral in-memory handoff for the initial session
// returned directly from POST /api/singleplayer/games so Round 1 starts
// without extra HTTP hops.

const KEY = 'terraguessr.solo.session.v1'

function parseSoloCredentials(raw: string): SoloCredentials | null | undefined {
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if (
    typeof record.id !== 'string' ||
    record.id.trim().length === 0 ||
    typeof record.playerToken !== 'string' ||
    record.playerToken.trim().length === 0
  ) {
    return undefined
  }
  return { id: record.id, playerToken: record.playerToken }
}

function serializeSoloCredentials(value: SoloCredentials | null): string | null {
  if (!value) return null
  return JSON.stringify({ id: value.id, playerToken: value.playerToken })
}

const store = createStore<SoloCredentials | null>(null, {
  persist: {
    key: KEY,
    storage: 'session',
    deserialize: parseSoloCredentials,
    serialize: serializeSoloCredentials,
  },
})

let initialSession: SoloSession | null = null

export function useGameCredentials(): SoloCredentials | null {
  return useStore(store)
}

export function setGameCredentials(
  credentials: SoloCredentials | null,
  session: SoloSession | null = null,
): void {
  const next = credentials ? { id: credentials.id, playerToken: credentials.playerToken } : null
  initialSession = next && session && session.id === next.id ? session : null
  store.set(next)
}

export function clearGameCredentials(): void {
  setGameCredentials(null)
}

export function consumeInitialGameSession(gameId: string): SoloSession | null {
  if (!initialSession || initialSession.id !== gameId) return null
  const session = initialSession
  initialSession = null
  return session
}
