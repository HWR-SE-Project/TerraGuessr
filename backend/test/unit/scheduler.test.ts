import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScheduledTask } from 'node-cron';
import {
  DEFAULT_STARTUP_CATCHUP_DELAY_MS,
  PURGE_CRON_EXPRESSION,
  PURGE_CRON_TIMEZONE,
  SESSION_PURGE_CRON_EXPRESSION,
  startScheduler,
  stopScheduler,
} from '../../src/scheduler/index.js';
import type {
  SchedulerClient,
  SchedulerHandle,
  SchedulerJobs,
} from '../../src/scheduler/index.js';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function emptySummaries() {
  const now = new Date('2026-12-05T12:00:00.000Z');
  return {
    gameResults: { checkedAt: now, deletedResults: 0 },
    authArtifacts: {
      deletedSessions: 0,
      deletedResetTokens: 0,
      deletedVerificationTokens: 0,
      deletedEmailChanges: 0,
    },
    gameSessions: {
      cutoff: now,
      settledStreetRounds: 0,
      settledLobbyResults: 0,
      deletedStreetGames: 0,
      deletedLobbies: 0,
    },
  };
}

describe('background purge scheduler', () => {
  let task: SchedulerHandle | undefined;

  afterEach(async () => {
    await stopScheduler(task);
    task = undefined;
    vi.useRealTimers();
  });

  it('schedules the daily retention purge at 03:00 UTC and hourly session purge', () => {
    const db = {} as unknown as SchedulerClient;

    task = startScheduler(db);

    expect(PURGE_CRON_EXPRESSION).toBe('0 3 * * *');
    expect(SESSION_PURGE_CRON_EXPRESSION).toBe('0 * * * *');
    expect(PURGE_CRON_TIMEZONE).toBe('UTC');
    expect(DEFAULT_STARTUP_CATCHUP_DELAY_MS).toBe(30_000);
    expect(task).toBeDefined();
    expect(typeof task.stop).toBe('function');
    expect(typeof task.destroy).toBe('function');
    expect(task.dailyTask).toBeDefined();
    expect(task.sessionTask).toBeDefined();
  });

  it('logs a failure through the injected logger if the purge throws, never a crash', async () => {
    const log = { info: vi.fn(), error: vi.fn() };
    const db = {
      $executeRaw: vi.fn().mockRejectedValue(new Error('db down')),
    } as unknown as SchedulerClient;

    task = startScheduler(db, log, { startupDelayMs: null });
    await task.execute();

    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'game result retention purge failed',
    );
  });

  it('runs a one-shot startup catch-up sweep after the configured delay', async () => {
    vi.useFakeTimers();
    const log = { info: vi.fn(), error: vi.fn() };
    const db = {} as unknown as SchedulerClient;
    const summaries = emptySummaries();
    const jobs: SchedulerJobs = {
      purgeGameResults: vi.fn().mockResolvedValue({
        ...summaries.gameResults,
        deletedResults: 3,
      }),
      purgeAuthArtifacts: vi.fn().mockResolvedValue({
        ...summaries.authArtifacts,
        deletedSessions: 2,
      }),
      purgeGameSessions: vi.fn().mockResolvedValue({
        ...summaries.gameSessions,
        deletedStreetGames: 1,
      }),
    };

    task = startScheduler(db, log, { startupDelayMs: 30_000, jobs });

    // Nothing runs before the startup delay elapses (cold starts / probes stay fast).
    await vi.advanceTimersByTimeAsync(29_999);
    expect(jobs.purgeGameSessions).not.toHaveBeenCalled();
    expect(jobs.purgeGameResults).not.toHaveBeenCalled();
    expect(jobs.purgeAuthArtifacts).not.toHaveBeenCalled();

    // Once the delay elapses, all three idempotent maintenance jobs run once.
    await vi.advanceTimersByTimeAsync(1);
    expect(jobs.purgeGameSessions).toHaveBeenCalledTimes(1);
    expect(jobs.purgeGameResults).toHaveBeenCalledTimes(1);
    expect(jobs.purgeAuthArtifacts).toHaveBeenCalledTimes(1);
    expect(log.error).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      { delayMs: 30_000 },
      'running startup catch-up maintenance purge',
    );

    // One-shot: advancing further without hitting a cron boundary does not re-run.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(jobs.purgeGameSessions).toHaveBeenCalledTimes(1);
    expect(jobs.purgeGameResults).toHaveBeenCalledTimes(1);
    expect(jobs.purgeAuthArtifacts).toHaveBeenCalledTimes(1);
  });

  it('cancels the startup catch-up timer when stopped before the delay elapses', async () => {
    vi.useFakeTimers();
    const log = { info: vi.fn(), error: vi.fn() };
    const db = {} as unknown as SchedulerClient;
    const summaries = emptySummaries();
    const jobs: SchedulerJobs = {
      purgeGameResults: vi.fn().mockResolvedValue(summaries.gameResults),
      purgeAuthArtifacts: vi.fn().mockResolvedValue(summaries.authArtifacts),
      purgeGameSessions: vi.fn().mockResolvedValue(summaries.gameSessions),
    };

    task = startScheduler(db, log, { startupDelayMs: 30_000, jobs });

    await vi.advanceTimersByTimeAsync(10_000);
    await stopScheduler(task);
    task = undefined;

    await vi.advanceTimersByTimeAsync(60_000);
    expect(jobs.purgeGameSessions).not.toHaveBeenCalled();
    expect(jobs.purgeGameResults).not.toHaveBeenCalled();
    expect(jobs.purgeAuthArtifacts).not.toHaveBeenCalled();
  });

  it('prevents overlapping runs of the same job and releases the guard after completion', async () => {
    vi.useFakeTimers();
    const log = { info: vi.fn(), error: vi.fn() };
    const db = {} as unknown as SchedulerClient;
    const summaries = emptySummaries();

    const firstResults = createDeferred<typeof summaries.gameResults>();
    const firstAuth = createDeferred<typeof summaries.authArtifacts>();
    const firstSessions = createDeferred<typeof summaries.gameSessions>();

    const jobs: SchedulerJobs = {
      purgeGameResults: vi
        .fn()
        .mockReturnValueOnce(firstResults.promise)
        .mockResolvedValue(summaries.gameResults),
      purgeAuthArtifacts: vi
        .fn()
        .mockReturnValueOnce(firstAuth.promise)
        .mockResolvedValue(summaries.authArtifacts),
      purgeGameSessions: vi
        .fn()
        .mockReturnValueOnce(firstSessions.promise)
        .mockResolvedValue(summaries.gameSessions),
    };

    task = startScheduler(db, log, { startupDelayMs: 5_000, jobs });

    // Startup catch-up kicks off all three jobs.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(jobs.purgeGameSessions).toHaveBeenCalledTimes(1);
    expect(jobs.purgeGameResults).toHaveBeenCalledTimes(1);
    expect(jobs.purgeAuthArtifacts).toHaveBeenCalledTimes(1);

    // Concurrent cron execution while startup catch-up is still in flight is skipped.
    const overlapping = task.execute();
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs.purgeGameSessions).toHaveBeenCalledTimes(1);
    expect(jobs.purgeGameResults).toHaveBeenCalledTimes(1);
    expect(jobs.purgeAuthArtifacts).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(
      { job: 'expired game session purge' },
      'scheduled job skipped because previous run is still in progress',
    );
    expect(log.info).toHaveBeenCalledWith(
      { job: 'game result retention purge' },
      'scheduled job skipped because previous run is still in progress',
    );
    expect(log.info).toHaveBeenCalledWith(
      { job: 'auth cleanup' },
      'scheduled job skipped because previous run is still in progress',
    );

    // Once the in-flight run completes, subsequent runs proceed normally.
    firstResults.resolve(summaries.gameResults);
    firstAuth.resolve(summaries.authArtifacts);
    firstSessions.resolve(summaries.gameSessions);
    await overlapping;

    await task.execute();
    expect(jobs.purgeGameSessions).toHaveBeenCalledTimes(2);
    expect(jobs.purgeGameResults).toHaveBeenCalledTimes(2);
    expect(jobs.purgeAuthArtifacts).toHaveBeenCalledTimes(2);
  });

  it('catches and logs errors during startup catch-up without crashing or wedging future runs', async () => {
    vi.useFakeTimers();
    const log = { info: vi.fn(), error: vi.fn() };
    const db = {} as unknown as SchedulerClient;
    const summaries = emptySummaries();
    const jobs: SchedulerJobs = {
      purgeGameResults: vi
        .fn()
        .mockRejectedValueOnce(new Error('retention query failed'))
        .mockResolvedValue(summaries.gameResults),
      purgeAuthArtifacts: vi
        .fn()
        .mockImplementationOnce(() => {
          throw new Error('sync auth failure');
        })
        .mockResolvedValue(summaries.authArtifacts),
      purgeGameSessions: vi.fn().mockResolvedValue(summaries.gameSessions),
    };

    task = startScheduler(db, log, { startupDelayMs: 1_000, jobs });

    await vi.advanceTimersByTimeAsync(1_000);

    // Failures are logged via Pino and do not block sibling jobs.
    expect(jobs.purgeGameSessions).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'game result retention purge failed',
    );
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'auth cleanup failed',
    );

    // Single-flight guards released cleanly after failure so the next run succeeds.
    await task.execute();
    expect(jobs.purgeGameResults).toHaveBeenCalledTimes(2);
    expect(jobs.purgeAuthArtifacts).toHaveBeenCalledTimes(2);
    expect(jobs.purgeGameSessions).toHaveBeenCalledTimes(2);
  });

  it('stopScheduler stops and destroys a task and ignores undefined', async () => {
    const fakeTask = {
      stop: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn().mockResolvedValue(undefined),
    } as unknown as ScheduledTask;

    await stopScheduler(undefined);
    await stopScheduler(fakeTask);

    expect(fakeTask.stop).toHaveBeenCalledTimes(1);
    expect(fakeTask.destroy).toHaveBeenCalledTimes(1);
  });
});
