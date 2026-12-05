import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import type { LocationProvider, LocationTarget } from './provider.js';
import type { IntelligenceLookup, LocationLocator } from './locationSelection.js';
import { nextExclusions, selectRoundWithWeather } from './locationSelection.js';
import { LocationError } from './providerErrors.js';

/**
 * In-flight singleplayer round preparations keyed by `<gameId>:<roundNumber>`.
 * Shared between background prefetch (started when round N begins) and
 * foreground `POST .../rounds` so they never duplicate provider/weather calls
 * or exceed the 3-location R13 budget.
 */
const inFlightPreparations = new Map<string, Promise<void>>();

function prepKey(gameId: string, roundNumber: number): string {
  return `${gameId}:${roundNumber}`;
}

/** Return the in-flight preparation promise for `(gameId, roundNumber)`, if any. */
export function pendingSoloPrefetch(
  gameId: string,
  roundNumber: number,
): Promise<void> | undefined {
  return inFlightPreparations.get(prepKey(gameId, roundNumber));
}

/**
 * Single shared preparation record for upcoming round `roundNumber` (R12/R13).
 * Starts as soon as round `roundNumber - 1` begins (and re-verifies on round
 * finalization if weather expired), stores target + scene + expiry + attempted
 * indices, and caps distinct locations fetched at 3 across prefetch and start.
 */
export function prefetchNextSoloRound(
  gameId: string,
  roundNumber: number,
  db: Pick<PrismaClient, 'soloGame'>,
  provider: LocationProvider,
  intelligence: IntelligenceLookup,
  locate?: LocationLocator,
): Promise<void> {
  const key = prepKey(gameId, roundNumber);
  const existing = inFlightPreparations.get(key);
  if (existing) return existing;

  const job = (async () => {
    try {
      const game = await db.soloGame.findUnique({
        where: { id: gameId },
        include: {
          rounds: { orderBy: { number: 'asc' }, select: { number: true, targetIndex: true } },
        },
      });
      if (!game) return;
      if (game.roundsTotal != null && roundNumber > game.roundsTotal) return;
      if (game.rounds.length + 1 !== roundNumber) return;

      const sameRound =
        game.nextRoundNumber === roundNumber ||
        (game.nextRoundNumber === null && game.nextLocationId !== null);

      if (sameRound && game.nextExhausted) return;
      if (
        sameRound &&
        game.nextLocationId !== null &&
        game.nextSceneJson !== null &&
        game.nextWeatherValidUntil !== null &&
        game.nextWeatherValidUntil.getTime() > Date.now()
      ) {
        return; // Already prepared with fresh weather.
      }
      if (
        sameRound &&
        game.nextLocationId !== null &&
        game.nextWeatherValidUntil === null
      ) {
        // Preserve a pre-seeded/legacy target so startRound validates/consumes it.
        return;
      }

      const used = game.rounds.map((r) => r.targetIndex);
      const alreadyAttempted = sameRound ? game.nextAttemptedIndices : [];
      const expiredTarget: LocationTarget | undefined =
        sameRound &&
        game.nextLocationId !== null &&
        game.nextTargetIndex !== null &&
        game.nextTargetLat !== null &&
        game.nextTargetLon !== null
          ? {
              locationId: game.nextLocationId,
              targetIndex: game.nextTargetIndex,
              lat: game.nextTargetLat,
              lon: game.nextTargetLon,
            }
          : undefined;

      try {
        const prepared = await selectRoundWithWeather(
          nextExclusions(used),
          provider,
          intelligence,
          { locate, prefetched: expiredTarget, alreadyAttempted },
        );
        await db.soloGame.updateMany({
          where: {
            id: gameId,
            OR: [
              { nextRoundNumber: null },
              { nextRoundNumber: { lte: roundNumber } },
            ],
          },
          data: {
            nextRoundNumber: roundNumber,
            nextTargetIndex: prepared.target.targetIndex,
            nextLocationId: prepared.target.locationId,
            nextTargetLat: prepared.target.lat,
            nextTargetLon: prepared.target.lon,
            nextSceneJson: prepared.scene as unknown as Prisma.InputJsonValue,
            nextWeatherValidUntil: prepared.weatherValidUntil,
            nextAttemptedIndices: prepared.attemptedIndices,
            nextExhausted: false,
          },
        });
      } catch (error) {
        if (error instanceof LocationError && error.code === 'WEATHER_UNAVAILABLE') {
          await db.soloGame.updateMany({
            where: {
              id: gameId,
              OR: [
                { nextRoundNumber: null },
                { nextRoundNumber: { lte: roundNumber } },
              ],
            },
            data: {
              nextRoundNumber: roundNumber,
              nextTargetIndex: null,
              nextLocationId: null,
              nextTargetLat: null,
              nextTargetLon: null,
              nextSceneJson: Prisma.DbNull,
              nextWeatherValidUntil: null,
              nextAttemptedIndices: [...(error.attemptedIndices ?? alreadyAttempted)],
              nextExhausted: true,
            },
          });
        }
      }
    } catch {
      // Best-effort: never let an unhandled background rejection crash the process.
    }
  })().finally(() => {
    inFlightPreparations.delete(key);
  });

  inFlightPreparations.set(key, job);
  return job;
}
