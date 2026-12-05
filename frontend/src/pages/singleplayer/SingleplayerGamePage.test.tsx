import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../../services'
import { setGameCredentials } from '../../state/game'
import { SingleplayerGamePage } from './SingleplayerGamePage'

const SOLO_KEY = 'terraguessr.solo.session.v1'

afterEach(() => {
  cleanup()
  setGameCredentials(null)
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('SingleplayerGamePage start failures', () => {
  it('displays a clear error screen instead of the session summary when weather retrieval fails, and allows retrying', async () => {
    const user = userEvent.setup()
    const errorMessage = 'No location with available weather data could be found nearby. Please retry.'
    setGameCredentials({ id: 'game-1', playerToken: 'token-1' })

    vi.spyOn(api.singleplayer, 'session').mockResolvedValue({
      id: 'game-1',
      difficulty: 'easy',
      totalScore: 0,
      activeRound: null,
      results: [],
    })
    const nextSpy = vi.spyOn(api.singleplayer, 'next')
      .mockRejectedValueOnce(new Error(errorMessage))
      .mockResolvedValueOnce({
        id: 'round-1',
        number: 1,
        scene: {
          biome: 'urban',
          weather: 'clear',
          lighting: 'day',
          temperatureBand: 'mild',
          windBand: 'calm',
          seed: 42,
        },
        startedAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 420_000).toISOString(),
        attemptsUsed: 0,
        attemptsTotal: 3,
        rules: {
          timeLimitSeconds: 420,
          attemptsPerRound: 3,
          selectionMode: 'list',
          countryBorders: true,
          extraData: { mode: 'free' },
        },
        selection: null,
        candidates: [{ id: '0', name: 'London', region: 'EUROPE', lat: 51.5074, lon: -0.1278 }],
        extraData: { mode: 'immediate', cost: null, availableAt: null, unlocked: true, pointsSpent: 0 },
      })
    vi.spyOn(api.singleplayer, 'intelligence').mockResolvedValue({
      fetchedAt: new Date().toISOString(),
      cached: false,
      weather: {
        modelTime: new Date().toISOString(),
        temperatureC: 12,
        condition: 'Clear sky',
        windSpeedKmh: 7.2,
        windDirectionDeg: null,
        humidityPct: 60,
        pressureHpa: 1012,
        precipitationMm: 0,
        precipitationIntervalMinutes: 15,
      },
      environment: { elevationM: 10, reliefM: 5, terrain: 'Low relief', biome: null, vegetation: null },
      climate: null,
    })

    render(
      <MemoryRouter>
        <SingleplayerGamePage />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: 'Could not start the game' })).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent(errorMessage)
    expect(screen.queryByText('Well explored!')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(nextSpy).toHaveBeenCalledTimes(2)
    expect(await screen.findByRole('button', { name: 'Submit guess' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Could not start the game' })).not.toBeInTheDocument()
  })

  it('places Play again and Back home above the scrollable round breakdown on the summary screen', async () => {
    const user = userEvent.setup()
    setGameCredentials({ id: 'game-2', playerToken: 'token-2' })

    vi.spyOn(api.singleplayer, 'session').mockResolvedValue({
      id: 'game-2',
      difficulty: 'easy',
      totalScore: 7480,
      activeRound: null,
      results: [
        {
          roundId: 'round-1',
          number: 1,
          guess: { lat: 48.85, lon: 2.35 },
          actual: { lat: 51.5, lon: -0.12 },
          distanceKm: 343.5,
          score: 2480,
        },
        {
          roundId: 'round-2',
          number: 2,
          guess: { lat: 35.68, lon: 139.76 },
          actual: { lat: 35.68, lon: 139.76 },
          distanceKm: 0,
          score: 5000,
        },
      ],
    })
    vi.spyOn(api.singleplayer, 'next').mockRejectedValueOnce(new Error('Temporary error'))
    vi.spyOn(api.singleplayer, 'end').mockResolvedValue(undefined)

    render(
      <MemoryRouter>
        <SingleplayerGamePage />
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: 'View summary' }))

    const playAgain = await screen.findByRole('button', { name: 'Play again' })
    const backHome = screen.getByRole('button', { name: 'Back home' })
    const breakdown = screen.getByRole('region', { name: 'Round breakdown' })

    expect(playAgain.compareDocumentPosition(breakdown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(backHome.compareDocumentPosition(breakdown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(breakdown).toHaveTextContent('Round 1')
    expect(breakdown).toHaveTextContent('Round 2')
    expect(sessionStorage.getItem(SOLO_KEY)).toBeNull()
  })
})

describe('SingleplayerGamePage finite round sessions', () => {
  it('shows round progress in the HUD, finishes automatically after the final round, and preserves roundsTotal on Play again', async () => {
    const user = userEvent.setup()
    setGameCredentials({ id: 'game-finite', playerToken: 'token-finite' })

    const activeFinalRound = {
      id: 'round-3',
      number: 3,
      scene: {
        biome: 'urban' as const,
        weather: 'clear' as const,
        lighting: 'day' as const,
        temperatureBand: 'mild' as const,
        windBand: 'calm' as const,
        seed: 77,
      },
      startedAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 420_000).toISOString(),
      attemptsUsed: 0,
      attemptsTotal: 3,
      rules: {
        timeLimitSeconds: 420,
        attemptsPerRound: 3,
        selectionMode: 'list' as const,
        countryBorders: true,
        extraData: { mode: 'free' as const },
      },
      selection: null,
      candidates: [{ id: '0', name: 'London', region: 'EUROPE', lat: 51.5074, lon: -0.1278 }],
      extraData: { mode: 'immediate' as const, cost: null, availableAt: null, unlocked: true, pointsSpent: 0 },
    }

    vi.spyOn(api.singleplayer, 'session').mockResolvedValue({
      id: 'game-finite',
      difficulty: 'easy',
      roundsTotal: 3,
      completed: false,
      totalScore: 8000,
      activeRound: activeFinalRound,
      results: [
        {
          roundId: 'round-1',
          number: 1,
          guess: { lat: 48.85, lon: 2.35 },
          actual: { lat: 48.85, lon: 2.35 },
          distanceKm: 0,
          score: 5000,
        },
        {
          roundId: 'round-2',
          number: 2,
          guess: { lat: 40.4, lon: -3.7 },
          actual: { lat: 41.3, lon: 2.1 },
          distanceKm: 500,
          score: 3000,
        },
      ],
    })
    vi.spyOn(api.singleplayer, 'intelligence').mockResolvedValue({
      fetchedAt: new Date().toISOString(),
      cached: false,
      weather: {
        modelTime: new Date().toISOString(),
        temperatureC: 12,
        condition: 'Clear sky',
        windSpeedKmh: 7.2,
        windDirectionDeg: null,
        humidityPct: 60,
        pressureHpa: 1012,
        precipitationMm: 0,
        precipitationIntervalMinutes: 15,
      },
      environment: { elevationM: 10, reliefM: 5, terrain: 'Low relief', biome: null, vegetation: null },
      climate: null,
    })
    vi.spyOn(api.singleplayer, 'selection').mockResolvedValue(undefined)
    vi.spyOn(api.singleplayer, 'guess').mockResolvedValue({
      finalized: true,
      attemptsRemaining: 0,
      result: {
        roundId: 'round-3',
        number: 3,
        guess: { lat: 51.5, lon: -0.12 },
        actual: { lat: 51.5, lon: -0.12 },
        placeName: 'London',
        distanceKm: 0,
        score: 5000,
      },
    })
    const endSpy = vi.spyOn(api.singleplayer, 'end').mockResolvedValue(undefined)
    const createSpy = vi.spyOn(api.singleplayer, 'create').mockResolvedValue({
      id: 'game-finite-2',
      playerToken: 'token-finite-2',
    })

    render(
      <MemoryRouter>
        <SingleplayerGamePage />
      </MemoryRouter>,
    )

    expect(await screen.findByText(/Round 3/)).toBeInTheDocument()
    expect(screen.getByText('/ 3')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /London/i }))
    await user.click(screen.getByRole('button', { name: 'Final submit' }))

    const resultDialog = await screen.findByRole('dialog', { name: 'Round 3 result' })
    expect(resultDialog).toHaveTextContent('Final round · 3 of 3')
    expect(screen.queryByRole('button', { name: 'Next round' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'View summary' }))

    expect(endSpy).toHaveBeenCalledWith({ id: 'game-finite', playerToken: 'token-finite' })
    expect(await screen.findByRole('heading', { name: 'Well explored!' })).toBeInTheDocument()
    expect(screen.getByText('You completed all 3 rounds.')).toBeInTheDocument()
    expect(screen.getByText('3 / 3')).toBeInTheDocument()
    expect(sessionStorage.getItem(SOLO_KEY)).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Play again' }))
    expect(createSpy).toHaveBeenCalledWith('easy', 3)
    await waitFor(() => {
      expect(JSON.parse(sessionStorage.getItem(SOLO_KEY)!)).toEqual({
        id: 'game-finite-2',
        playerToken: 'token-finite-2',
      })
    })
  })

  it('automatically transitions to the summary when loading an already-completed finite session', async () => {
    setGameCredentials({ id: 'game-done', playerToken: 'token-done' })

    vi.spyOn(api.singleplayer, 'session').mockResolvedValue({
      id: 'game-done',
      difficulty: 'medium',
      roundsTotal: 3,
      completed: true,
      totalScore: 9000,
      activeRound: null,
      results: [
        { roundId: 'r1', number: 1, guess: { lat: 0, lon: 0 }, actual: { lat: 0, lon: 0 }, distanceKm: 0, score: 3000 },
        { roundId: 'r2', number: 2, guess: { lat: 0, lon: 0 }, actual: { lat: 0, lon: 0 }, distanceKm: 0, score: 3000 },
        { roundId: 'r3', number: 3, guess: { lat: 0, lon: 0 }, actual: { lat: 0, lon: 0 }, distanceKm: 0, score: 3000 },
      ],
    })
    const nextSpy = vi.spyOn(api.singleplayer, 'next')
    const endSpy = vi.spyOn(api.singleplayer, 'end').mockResolvedValue(undefined)

    render(
      <MemoryRouter>
        <SingleplayerGamePage />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: 'Well explored!' })).toBeInTheDocument()
    expect(screen.getByText('You completed all 3 rounds.')).toBeInTheDocument()
    expect(nextSpy).not.toHaveBeenCalled()
    expect(endSpy).toHaveBeenCalledWith({ id: 'game-done', playerToken: 'token-done' })
  })

  it('uses a preloaded initial session immediately without extra session or next-round requests', async () => {
    const initialRound = {
      id: 'round-preloaded-1',
      number: 1,
      scene: {
        biome: 'urban' as const,
        weather: 'clear' as const,
        lighting: 'day' as const,
        temperatureBand: 'mild' as const,
        windBand: 'calm' as const,
        seed: 101,
      },
      startedAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 420_000).toISOString(),
      attemptsUsed: 0,
      attemptsTotal: 3,
      rules: {
        timeLimitSeconds: 420,
        attemptsPerRound: 3,
        selectionMode: 'list' as const,
        countryBorders: true,
        extraData: { mode: 'free' as const },
      },
      selection: null,
      candidates: [{ id: '0', name: 'London', region: 'EUROPE', lat: 51.5074, lon: -0.1278 }],
      extraData: { mode: 'immediate' as const, cost: null, availableAt: null, unlocked: true, pointsSpent: 0 },
    }
    setGameCredentials(
      { id: 'game-preloaded', playerToken: 'token-preloaded' },
      {
        id: 'game-preloaded',
        difficulty: 'easy',
        roundsTotal: 5,
        completed: false,
        totalScore: 0,
        activeRound: initialRound,
        results: [],
      },
    )

    const sessionSpy = vi.spyOn(api.singleplayer, 'session')
    const nextSpy = vi.spyOn(api.singleplayer, 'next')
    vi.spyOn(api.singleplayer, 'intelligence').mockResolvedValue({
      fetchedAt: new Date().toISOString(),
      cached: true,
      weather: {
        modelTime: new Date().toISOString(),
        temperatureC: 12,
        condition: 'Clear sky',
        windSpeedKmh: 7.2,
        windDirectionDeg: null,
        humidityPct: 60,
        pressureHpa: 1012,
        precipitationMm: 0,
        precipitationIntervalMinutes: 15,
      },
      environment: { elevationM: 10, reliefM: 5, terrain: 'Low relief', biome: null, vegetation: null },
      climate: null,
    })

    render(
      <MemoryRouter>
        <SingleplayerGamePage />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('button', { name: 'Submit guess' })).toBeVisible()
    expect(sessionSpy).not.toHaveBeenCalled()
    expect(nextSpy).not.toHaveBeenCalled()
  })

  it('lets a player finalize a round with their first submitted guess without picking a second location', async () => {
    const user = userEvent.setup()
    const initialRound = {
      id: 'round-finish-1',
      number: 1,
      scene: {
        biome: 'urban' as const,
        weather: 'clear' as const,
        lighting: 'day' as const,
        temperatureBand: 'mild' as const,
        windBand: 'calm' as const,
        seed: 202,
      },
      startedAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 420_000).toISOString(),
      attemptsUsed: 0,
      attemptsTotal: 3,
      rules: {
        timeLimitSeconds: 420,
        attemptsPerRound: 3,
        selectionMode: 'list' as const,
        countryBorders: true,
        extraData: { mode: 'free' as const },
      },
      selection: null,
      candidates: [
        { id: 'c1', name: 'London', region: 'EUROPE', lat: 51.5074, lon: -0.1278 },
        { id: 'c2', name: 'Paris', region: 'EUROPE', lat: 48.8566, lon: 2.3522 },
      ],
      extraData: { mode: 'immediate' as const, cost: null, availableAt: null, unlocked: true, pointsSpent: 0 },
    }
    setGameCredentials(
      { id: 'game-finish', playerToken: 'token-finish' },
      {
        id: 'game-finish',
        difficulty: 'easy',
        roundsTotal: 3,
        completed: false,
        totalScore: 0,
        activeRound: initialRound,
        results: [],
      },
    )

    vi.spyOn(api.singleplayer, 'intelligence').mockResolvedValue({
      fetchedAt: new Date().toISOString(),
      cached: true,
      weather: {
        modelTime: new Date().toISOString(),
        temperatureC: 12,
        condition: 'Clear sky',
        windSpeedKmh: 7.2,
        windDirectionDeg: null,
        humidityPct: 60,
        pressureHpa: 1012,
        precipitationMm: 0,
        precipitationIntervalMinutes: 15,
      },
      environment: { elevationM: 10, reliefM: 5, terrain: 'Low relief', biome: null, vegetation: null },
      climate: null,
    })
    vi.spyOn(api.singleplayer, 'selection').mockResolvedValue(undefined)
    const guessSpy = vi.spyOn(api.singleplayer, 'guess').mockResolvedValue({
      finalized: false,
      attemptsRemaining: 2,
    })
    const finishSpy = vi.spyOn(api.singleplayer, 'finish').mockResolvedValue({
      finalized: true,
      attemptsRemaining: 0,
      result: {
        roundId: 'round-finish-1',
        number: 1,
        guess: { lat: 51.5074, lon: -0.1278 },
        actual: { lat: 51.5074, lon: -0.1278 },
        placeName: 'London',
        distanceKm: 0,
        score: 5000,
      },
    })

    render(
      <MemoryRouter>
        <SingleplayerGamePage />
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: 'London, Europe' }))
    await user.click(screen.getByRole('button', { name: 'Submit guess' }))

    expect(guessSpy).toHaveBeenCalledWith(
      { id: 'game-finish', playerToken: 'token-finish' },
      'round-finish-1',
      { candidateId: 'c1' },
      false,
    )

    expect(screen.getByRole('button', { name: 'Submit guess' })).toBeDisabled()
    const finalButton = screen.getByRole('button', { name: 'Final submit' })
    expect(finalButton).toBeEnabled()

    await user.click(finalButton)

    expect(finishSpy).toHaveBeenCalledWith(
      { id: 'game-finish', playerToken: 'token-finish' },
      'round-finish-1',
    )
    const resultDialog = await screen.findByRole('dialog', { name: 'Round 1 result' })
    expect(resultDialog).toHaveTextContent('London')
    expect(resultDialog).toHaveTextContent('5,000')
  })
})

describe('SingleplayerGamePage reload resume and stale session cleanup', () => {
  it('resumes an active mid-round game from persisted credentials when initialSession is absent', async () => {
    setGameCredentials({ id: 'game-resume', playerToken: 'token-resume' })
    expect(JSON.parse(sessionStorage.getItem(SOLO_KEY)!)).toEqual({
      id: 'game-resume',
      playerToken: 'token-resume',
    })

    const sessionSpy = vi.spyOn(api.singleplayer, 'session').mockResolvedValue({
      id: 'game-resume',
      difficulty: 'easy',
      roundsTotal: 5,
      completed: false,
      totalScore: 4200,
      activeRound: {
        id: 'round-2',
        number: 2,
        scene: {
          biome: 'coast',
          weather: 'clear',
          lighting: 'day',
          temperatureBand: 'warm',
          windBand: 'breezy',
          seed: 303,
        },
        startedAt: new Date(Date.now() - 30_000).toISOString(),
        endsAt: new Date(Date.now() + 390_000).toISOString(),
        attemptsUsed: 1,
        attemptsTotal: 3,
        rules: {
          timeLimitSeconds: 420,
          attemptsPerRound: 3,
          selectionMode: 'list',
          countryBorders: true,
          extraData: { mode: 'free' },
        },
        selection: null,
        selectedCandidateId: null,
        submittedGuesses: [],
        submittedCandidateIds: ['c1'],
        candidates: [
          { id: 'c1', name: 'London', region: 'EUROPE', lat: 51.5074, lon: -0.1278 },
          { id: 'c2', name: 'Paris', region: 'EUROPE', lat: 48.8566, lon: 2.3522 },
        ],
        extraData: { mode: 'immediate', cost: null, availableAt: null, unlocked: true, pointsSpent: 0 },
      },
      results: [
        {
          roundId: 'round-1',
          number: 1,
          guess: { lat: 48.85, lon: 2.35 },
          actual: { lat: 48.85, lon: 2.35 },
          distanceKm: 120,
          score: 4200,
        },
      ],
    })
    const nextSpy = vi.spyOn(api.singleplayer, 'next')
    vi.spyOn(api.singleplayer, 'intelligence').mockResolvedValue({
      fetchedAt: new Date().toISOString(),
      cached: true,
      weather: {
        modelTime: new Date().toISOString(),
        temperatureC: 19,
        condition: 'Clear sky',
        windSpeedKmh: 12,
        windDirectionDeg: 180,
        humidityPct: 55,
        pressureHpa: 1015,
        precipitationMm: 0,
        precipitationIntervalMinutes: 15,
      },
      environment: { elevationM: 15, reliefM: 8, terrain: 'Low relief', biome: null, vegetation: null },
      climate: null,
    })

    render(
      <MemoryRouter initialEntries={['/singleplayer/play']}>
        <Routes>
          <Route path="/singleplayer/play" element={<SingleplayerGamePage />} />
          <Route path="/singleplayer" element={<div>Setup screen</div>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText(/Round 2/)).toBeInTheDocument()
    expect(screen.getByText('/ 5')).toBeInTheDocument()
    expect(screen.getByText('4,200')).toBeInTheDocument()
    // Prior submitted attempt is preserved so Final submit is enabled without a second pick.
    expect(screen.getByRole('button', { name: 'Final submit' })).toBeEnabled()
    expect(sessionSpy).toHaveBeenCalledWith({ id: 'game-resume', playerToken: 'token-resume' })
    expect(nextSpy).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(SOLO_KEY)).not.toBeNull()
  })

  it('clears persisted credentials and redirects cleanly to setup on 404 expired session without retrying', async () => {
    setGameCredentials({ id: 'game-expired', playerToken: 'token-expired' })
    expect(sessionStorage.getItem(SOLO_KEY)).not.toBeNull()

    const sessionSpy = vi
      .spyOn(api.singleplayer, 'session')
      .mockRejectedValue(new ApiError('NOT_FOUND', 'Game not found', 404))
    const nextSpy = vi.spyOn(api.singleplayer, 'next')

    render(
      <MemoryRouter initialEntries={['/singleplayer/play']}>
        <Routes>
          <Route path="/singleplayer/play" element={<SingleplayerGamePage />} />
          <Route path="/singleplayer" element={<div>Setup screen</div>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('Setup screen')).toBeVisible()
    expect(sessionStorage.getItem(SOLO_KEY)).toBeNull()
    expect(sessionSpy).toHaveBeenCalledTimes(1)
    expect(nextSpy).not.toHaveBeenCalled()
  })

  it('clears persisted credentials and shows summary when session expires mid-game with completed rounds', async () => {
    setGameCredentials({ id: 'game-mid-expire', playerToken: 'token-mid-expire' })

    vi.spyOn(api.singleplayer, 'session').mockResolvedValue({
      id: 'game-mid-expire',
      difficulty: 'easy',
      roundsTotal: 3,
      completed: false,
      totalScore: 4500,
      activeRound: null,
      results: [
        {
          roundId: 'r1',
          number: 1,
          guess: { lat: 51.5, lon: -0.12 },
          actual: { lat: 51.5, lon: -0.12 },
          distanceKm: 10,
          score: 4500,
        },
      ],
    })
    const nextSpy = vi
      .spyOn(api.singleplayer, 'next')
      .mockRejectedValue(new ApiError('GONE', 'Session expired', 410))

    render(
      <MemoryRouter initialEntries={['/singleplayer/play']}>
        <Routes>
          <Route path="/singleplayer/play" element={<SingleplayerGamePage />} />
          <Route path="/singleplayer" element={<div>Setup screen</div>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByRole('heading', { name: 'Well explored!' })).toBeInTheDocument()
    await waitFor(() => {
      expect(sessionStorage.getItem(SOLO_KEY)).toBeNull()
    })
    expect(nextSpy).toHaveBeenCalledTimes(1)
  })
})
