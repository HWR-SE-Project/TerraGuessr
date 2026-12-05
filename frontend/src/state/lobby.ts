import { createStore, useStore } from '../lib/store'

// The player's membership in a lobby (code + opaque token). The token is
// returned once by create/join; we keep it here so the waiting room and match
// pages can act on the player's behalf. Phase 2 keeps the same shape but
// persists/validates it against the backend.

export interface LobbySession {
  code: string
  token: string
  isHost: boolean
}

const KEY = 'terraguessr.lobby.session.v1'

function parseLobbySession(raw: string): LobbySession | null | undefined {
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if (
    typeof record.code !== 'string' ||
    typeof record.token !== 'string' ||
    typeof record.isHost !== 'boolean'
  ) {
    return undefined
  }
  return { code: record.code, token: record.token, isHost: record.isHost }
}

const store = createStore<LobbySession | null>(null, {
  persist: {
    key: KEY,
    deserialize: parseLobbySession,
    syncTabs: true,
  },
})

export function useLobbySession(): LobbySession | null {
  return useStore(store)
}

export function setLobbySession(session: LobbySession): void {
  store.set(session)
}

export function clearLobbySession(session?: LobbySession): boolean {
  if (session && store.get() !== session) return false
  store.set(null)
  return true
}
