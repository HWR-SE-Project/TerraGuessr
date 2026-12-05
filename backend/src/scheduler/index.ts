/**
 * In-process scheduler (R18, architecture.md §7a). Archive retention and
 * auth-artifact cleanup run daily; expired live-session settlement/deletion
 * runs hourly so expired games never rely on synchronous user-request purges.
 */

import cron from 'node-cron';
import type { ScheduledTask } from 'node-cron';

import {
  purgeExpiredGameResults,
  purgeExpiredGameSessions,
} from './purge.js';
import type {
  GamePurgeClient,
  GamePurgeSummary,
  SessionPurgeClient,
  SessionPurgeSummary,
} from './purge.js';
import { purgeExpiredAuthArtifacts } from './authCleanup.js';
import type { AuthCleanupClient, AuthCleanupSummary } from './authCleanup.js';

/** Daily at 03:00 UTC (6-month archive retention + auth artifact cleanup). */
export const PURGE_CRON_EXPRESSION = '0 3 * * *';
/** Hourly on the hour UTC (expired singleplayer games + lobbies). */
export const SESSION_PURGE_CRON_EXPRESSION = '0 * * * *';
export const PURGE_CRON_TIMEZONE = 'UTC';
/**
 * Default delay before the one-shot startup catch-up sweep runs so cold starts
 * and readiness/health probes are not slowed down when a container restarts
 * across a missed cron window (e.g. Render Free Tier spin-downs).
 */
export const DEFAULT_STARTUP_CATCHUP_DELAY_MS = 30_000;

/** Everything the scheduled maintenance jobs need. */
export type SchedulerClient = AuthCleanupClient &
  GamePurgeClient &
  SessionPurgeClient;

/** Pino-shaped logger (Fastify's `app.log`); keeps this module console-free. */
export interface SchedulerLogger {
  info(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

/** Injectable purge jobs for deterministic unit testing. */
export interface SchedulerJobs {
  purgeGameResults: (db: GamePurgeClient) => Promise<GamePurgeSummary>;
  purgeAuthArtifacts: (db: AuthCleanupClient) => Promise<AuthCleanupSummary>;
  purgeGameSessions: (db: SessionPurgeClient) => Promise<SessionPurgeSummary>;
}

export interface SchedulerOptions {
  /**
   * Delay in milliseconds before running the one-shot startup catch-up sweep.
   * Set to `null` (or a negative number) to disable startup catch-up.
   * Defaults to `DEFAULT_STARTUP_CATCHUP_DELAY_MS` (30 seconds).
   */
  startupDelayMs?: number | null;
  /** Optional job overrides for tests. */
  jobs?: Partial<SchedulerJobs>;
}

/** Controllable handle covering every scheduled task registered by `startScheduler`. */
export interface SchedulerHandle {
  dailyTask: ScheduledTask;
  sessionTask: ScheduledTask;
  execute(): Promise<void>;
  stop(): Promise<void>;
  destroy(): Promise<void>;
}

const noopLogger: SchedulerLogger = { info: () => {}, error: () => {} };

/**
 * In-process single-flight guard: prevents overlapping runs of the same purge
 * job (e.g. startup catch-up coinciding with a cron tick, or slow ticks
 * stacking up) while catching and logging any failure without rejecting.
 */
function createSingleFlightJob(
  name: string,
  run: () => Promise<void>,
  log: SchedulerLogger,
): () => Promise<void> {
  let inFlight: Promise<void> | null = null;

  return () => {
    if (inFlight !== null) {
      log.info(
        { job: name },
        'scheduled job skipped because previous run is still in progress',
      );
      return inFlight;
    }

    const execution = Promise.resolve()
      .then(() => run())
      .catch((err: unknown) => {
        log.error({ err }, `${name} failed`);
      })
      .finally(() => {
        if (inFlight === execution) {
          inFlight = null;
        }
      });

    inFlight = execution;
    return execution;
  };
}

/**
 * Registers the daily retention/auth cleanup, hourly expired-session purge,
 * and a delayed one-shot startup catch-up sweep, returning a handle so the
 * caller can cancel timers and stop every task on shutdown. Tests never start
 * it automatically.
 */
export function startScheduler(
  db: SchedulerClient,
  log: SchedulerLogger = noopLogger,
  options: SchedulerOptions = {},
): SchedulerHandle {
  const purgeGameResults = options.jobs?.purgeGameResults ?? purgeExpiredGameResults;
  const purgeAuthArtifacts = options.jobs?.purgeAuthArtifacts ?? purgeExpiredAuthArtifacts;
  const purgeGameSessions = options.jobs?.purgeGameSessions ?? purgeExpiredGameSessions;

  const runGameResultPurge = createSingleFlightJob(
    'game result retention purge',
    async () => {
      const summary = await purgeGameResults(db);
      if (summary.deletedResults > 0) {
        log.info(
          {
            deletedResults: summary.deletedResults,
            checkedAt: summary.checkedAt.toISOString(),
          },
          'game result retention purge completed',
        );
      }
    },
    log,
  );

  const runAuthCleanup = createSingleFlightJob(
    'auth cleanup',
    async () => {
      const summary = await purgeAuthArtifacts(db);
      const total =
        summary.deletedSessions +
        summary.deletedResetTokens +
        summary.deletedVerificationTokens +
        summary.deletedEmailChanges;
      if (total > 0) log.info(summary, 'auth cleanup completed');
    },
    log,
  );

  const runSessionPurge = createSingleFlightJob(
    'expired game session purge',
    async () => {
      const summary = await purgeGameSessions(db);
      if (summary.deletedStreetGames + summary.deletedLobbies > 0) {
        log.info(summary, 'expired game session purge completed');
      }
    },
    log,
  );

  const runDailyJobs = async (): Promise<void> => {
    await Promise.all([runGameResultPurge(), runAuthCleanup()]);
  };

  const dailyTask = cron.schedule(
    PURGE_CRON_EXPRESSION,
    () => runDailyJobs(),
    { timezone: PURGE_CRON_TIMEZONE },
  );

  const sessionTask = cron.schedule(
    SESSION_PURGE_CRON_EXPRESSION,
    () => runSessionPurge(),
    { timezone: PURGE_CRON_TIMEZONE },
  );

  let stopped = false;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;

  function clearStartupTimer(): void {
    if (startupTimer !== null) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
  }

  const startupDelayMs =
    options.startupDelayMs === undefined
      ? DEFAULT_STARTUP_CATCHUP_DELAY_MS
      : options.startupDelayMs;

  if (startupDelayMs !== null && startupDelayMs >= 0) {
    startupTimer = setTimeout(() => {
      startupTimer = null;
      if (stopped) return;
      log.info(
        { delayMs: startupDelayMs },
        'running startup catch-up maintenance purge',
      );
      void Promise.all([runSessionPurge(), runDailyJobs()]);
    }, startupDelayMs);
    startupTimer.unref?.();
  }

  return {
    dailyTask,
    sessionTask,
    async execute() {
      await Promise.all([dailyTask.execute(), sessionTask.execute()]);
    },
    async stop() {
      stopped = true;
      clearStartupTimer();
      await Promise.all([dailyTask.stop(), sessionTask.stop()]);
    },
    async destroy() {
      stopped = true;
      clearStartupTimer();
      await Promise.all([dailyTask.destroy(), sessionTask.destroy()]);
    },
  };
}

/** Stops and destroys all scheduled tasks during graceful shutdown. */
export async function stopScheduler(
  task: Pick<ScheduledTask, 'stop' | 'destroy'> | undefined,
): Promise<void> {
  if (!task) return;
  await task.stop();
  await task.destroy();
}
