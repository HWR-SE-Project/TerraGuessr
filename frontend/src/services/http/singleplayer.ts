// Real singleplayer service. Same method names/shapes as
// services/mock/singleplayer.ts, backed by backend/src/modules/singleplayer/routes.ts.

import type {
  Difficulty,
  GeographicIntelligence,
  GuessInput,
  SoloCredentials,
  SoloGameStartResponse,
  SoloGuessResponse,
  SoloRound,
  SoloSession,
} from '../../lib/contracts'
import { apiFetch } from './client'

const path = (id: string) => `/singleplayer/games/${encodeURIComponent(id)}`

export const singleplayerHttp = {
  config(): Promise<{ available: boolean; provider: 'diorama'; serverKeyConfigured: boolean }> {
    return apiFetch('/singleplayer/config')
  },

  warm(): Promise<void> {
    return apiFetch<void>('/singleplayer/warm', { method: 'POST' })
  },

  create(difficulty: Difficulty = 'medium', roundsTotal?: number | null): Promise<SoloGameStartResponse> {
    return apiFetch<SoloGameStartResponse>('/singleplayer/games', {
      method: 'POST',
      body:
        roundsTotal === undefined
          ? { difficulty, startFirstRound: true }
          : { difficulty, roundsTotal, startFirstRound: true },
    })
  },

  session(credentials: SoloCredentials): Promise<SoloSession> {
    return apiFetch<SoloSession>(path(credentials.id), {
      playerToken: credentials.playerToken,
    })
  },

  next(credentials: SoloCredentials): Promise<SoloRound> {
    return apiFetch<SoloRound>(`${path(credentials.id)}/rounds`, {
      method: 'POST',
      playerToken: credentials.playerToken,
    })
  },

  intelligence(
    credentials: SoloCredentials,
    roundId: string,
    signal?: AbortSignal,
  ): Promise<GeographicIntelligence> {
    return apiFetch<GeographicIntelligence>(
      `${path(credentials.id)}/rounds/${encodeURIComponent(roundId)}/intelligence`,
      { playerToken: credentials.playerToken, signal },
    )
  },

  selection(credentials: SoloCredentials, roundId: string, choice: GuessInput): Promise<void> {
    return apiFetch<void>(`${path(credentials.id)}/rounds/${encodeURIComponent(roundId)}/selection`, {
      method: 'PUT',
      body: choice,
      playerToken: credentials.playerToken,
    })
  },

  unlock(credentials: SoloCredentials, roundId: string): Promise<SoloRound> {
    return apiFetch<SoloRound>(`${path(credentials.id)}/rounds/${encodeURIComponent(roundId)}/unlock`, {
      method: 'POST',
      playerToken: credentials.playerToken,
    })
  },

  retry(credentials: SoloCredentials, roundId: string): Promise<SoloRound> {
    return apiFetch<SoloRound>(`${path(credentials.id)}/rounds/${encodeURIComponent(roundId)}/retry`, {
      method: 'POST',
      playerToken: credentials.playerToken,
    })
  },

  guess(
    credentials: SoloCredentials,
    roundId: string,
    guess: GuessInput,
    final = false,
  ): Promise<SoloGuessResponse> {
    return apiFetch<SoloGuessResponse>(`${path(credentials.id)}/rounds/${encodeURIComponent(roundId)}/guess`, {
      method: 'POST',
      body: { ...guess, final },
      playerToken: credentials.playerToken,
    })
  },

  finish(
    credentials: SoloCredentials,
    roundId: string,
  ): Promise<SoloGuessResponse> {
    return apiFetch<SoloGuessResponse>(`${path(credentials.id)}/rounds/${encodeURIComponent(roundId)}/finish`, {
      method: 'POST',
      playerToken: credentials.playerToken,
    })
  },

  end(credentials: SoloCredentials): Promise<void> {
    return apiFetch<void>(path(credentials.id), {
      method: 'DELETE',
      playerToken: credentials.playerToken,
    })
  },
}
