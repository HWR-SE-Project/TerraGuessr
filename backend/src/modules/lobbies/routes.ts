/**
 * Lobby routes (R16). Create/join are anonymous resource creation; leaving and
 * deleting require the client-held lobby token via `X-Lobby-Token` (ADR-0011).
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { normalizeIP } from '@fastify/rate-limit';

import { prisma } from '../../db/prisma.js';
import { RATE_LIMITS } from '../../config/constants.js';
import { sha256Hex } from '../../lib/crypto.js';
import { hashPlayerToken, readTokenHeader } from '../../plugins/auth.js';
import { AppError } from '../../plugins/errors.js';
import {
  CreateLobbyBody,
  CreateLobbyResponse,
  JoinLobbyBody,
  JoinLobbyResponse,
  LobbyCodeParams,
  LobbyGuessBody,
  LobbyGuessResponse,
  LobbyMatchResponse,
  LobbyRoundParams,
  LobbySelectionBody,
  LobbyView,
} from '../../contracts/lobbies.js';
import {
  LobbyNotFoundError,
  createLobby,
  deleteLobby,
  getLobby,
  joinLobby,
  leaveLobby,
} from './service.js';
import {
  continueLobbyRoundReview,
  finishLobbyRound,
  getLobbyMatch,
  getLobbyRoundIntelligence,
  requestLobbyContinue,
  saveLobbySelection,
  startLobbyMatch,
  submitLobbyGuess,
  unlockLobbyExtraData,
} from './match.js';
import { IntelligenceResponse } from '../intelligence/contract.js';
import { optionalSessionUserId } from '../auth/session.js';
import type { IntelligenceLookup, LocationLocator } from '../singleplayer/locationSelection.js';
import {
  catalogLocationProvider,
  type LocationProvider,
} from '../singleplayer/provider.js';

/** Read the lobby token header; missing/blank is a 404, never a 401. */
function requireLobbyToken(request: FastifyRequest): string {
  const rawToken = readTokenHeader(request, 'x-lobby-token');
  if (rawToken === undefined) {
    throw new LobbyNotFoundError();
  }
  return rawToken;
}

/** Optional token, used by the public read so the host can identify itself. */
function optionalLobbyToken(request: FastifyRequest): string | undefined {
  return readTokenHeader(request, 'x-lobby-token');
}

/**
 * Opaque lobby tokens are 256-bit base64url strings (43 chars from
 * `generatePlayerToken()`). Rejecting empty, short, malformed, or oversized
 * headers before hashing avoids hashing arbitrary untrusted payloads and keeps
 * unauthenticated / invalid headers on the IP fallback bucket.
 */
const LOBBY_POLL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

/**
 * Derive the rate-limit bucket for lobby polling routes (`GET /api/lobbies/:code`
 * and `GET /api/lobbies/:code/match`). Valid-format `X-Lobby-Token` headers are
 * keyed by SHA-256 hash (`lobby-poll:<hash>`) so players behind a shared NAT do
 * not exhaust each other's quota; missing or malformed tokens fall back to the
 * normalized client IP.
 */
export function lobbyPollRateLimitKey(request: FastifyRequest): string {
  const rawToken = readTokenHeader(request, 'x-lobby-token');
  if (rawToken !== undefined && LOBBY_POLL_TOKEN_PATTERN.test(rawToken)) {
    return `lobby-poll:${hashPlayerToken(rawToken)}`;
  }
  return normalizeIP(request.ip);
}

/**
 * Compute a deterministic weak ETag (`W/"<hex>"`) from a serialized player-scoped
 * lobby/match snapshot. Both `LobbyView` and `LobbyMatchResponse` contain only
 * persisted timestamps (no per-request volatile clocks), so idle polls produce
 * identical tags until server state actually changes.
 */
export function computeWeakEtag(payload: unknown): string {
  return `W/"${sha256Hex(JSON.stringify(payload)).slice(0, 32)}"`;
}

function stripWeakPrefix(tag: string): string {
  return tag.startsWith('W/') ? tag.slice(2) : tag;
}

/**
 * RFC 9110 §13.1.2 weak comparison for `If-None-Match`, supporting `*`,
 * optional `W/` prefixes, and comma-separated ETag lists.
 */
export function ifNoneMatchMatches(
  header: string | string[] | undefined,
  currentEtag: string,
): boolean {
  if (!header) return false;
  const raw = Array.isArray(header) ? header.join(',') : header;
  const currentOpaque = stripWeakPrefix(currentEtag.trim());
  for (const candidate of raw.split(',')) {
    const trimmed = candidate.trim();
    if (trimmed === '*') return true;
    if (trimmed.length > 0 && stripWeakPrefix(trimmed) === currentOpaque) {
      return true;
    }
  }
  return false;
}

function respondWithEtag<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  payload: T,
): T | FastifyReply {
  const etag = computeWeakEtag(payload);
  reply.header('ETag', etag);
  reply.header('Cache-Control', 'private, no-cache');
  if (ifNoneMatchMatches(request.headers['if-none-match'], etag)) {
    return reply.code(304).send();
  }
  return payload;
}

export interface LobbyRouteOptions {
  provider?: LocationProvider;
  intelligence?: IntelligenceLookup;
  locate?: LocationLocator;
  /** Override the coarse per-IP polling ceiling (defaults to `RATE_LIMITS.pollIp`). */
  pollIpRateLimit?: { max: number; timeWindow: string | number };
}

/** Register the lobby routes. `db` and provider are injectable for tests. */
export function registerLobbiesRoutes(
  app: FastifyInstance,
  db: PrismaClient = prisma,
  options: LobbyRouteOptions = {},
): void {
  const provider = options.provider ?? catalogLocationProvider();
  const intelligence = options.intelligence;
  const locate = options.locate;
  const pollRouteRateLimit = {
    ...RATE_LIMITS.poll,
    keyGenerator: lobbyPollRateLimitKey,
  };
  const pollIpLimit = options.pollIpRateLimit ?? RATE_LIMITS.pollIp;
  const checkPollIpLimit = app.hasDecorator('createRateLimit')
    ? app.createRateLimit({
        max: pollIpLimit.max,
        timeWindow: pollIpLimit.timeWindow,
      })
    : null;

  function rejectPollRateLimit(
    reply: FastifyReply,
    limit: { max: number; ttlInSeconds: number },
  ): never {
    const retryAfter = Math.max(1, limit.ttlInSeconds);
    reply.header('x-ratelimit-limit', limit.max);
    reply.header('x-ratelimit-remaining', 0);
    reply.header('x-ratelimit-reset', retryAfter);
    reply.header('retry-after', retryAfter);
    throw new AppError(429, 'Too many requests', 'RATE_LIMITED');
  }

  // Peek before the per-token limiter so an IP that already exhausted the coarse
  // ceiling cannot keep inserting fresh random-token keys into the local LRU,
  // while incrementing only in `preValidation` so a single over-quota client
  // behind a shared NAT cannot burn the IP ceiling for other players.
  const pollRouteHooks = checkPollIpLimit
    ? {
        onRequest: async (request: FastifyRequest, reply: FastifyReply) => {
          const result = await checkPollIpLimit(request, { increment: false });
          if (!result.isAllowed && result.isExceeded) {
            rejectPollRateLimit(reply, result);
          }
        },
        preValidation: async (request: FastifyRequest, reply: FastifyReply) => {
          const result = await checkPollIpLimit(request);
          if (!result.isAllowed && result.isExceeded) {
            rejectPollRateLimit(reply, result);
          }
        },
      }
    : {};

  app.post(
    '/api/lobbies',
    {
      // Phase C: anonymous resource creation — bound abuse.
      config: { rateLimit: RATE_LIMITS.read },
      schema: {
        body: CreateLobbyBody,
        response: { 201: CreateLobbyResponse },
      },
    },
    async (request, reply) => {
      const body = request.body as CreateLobbyBody;
      const view = await createLobby(
        body,
        db,
        await optionalSessionUserId(request, db),
      );
      reply.code(201);
      return view;
    },
  );

  app.get(
    '/api/lobbies/:code',
    {
      config: { rateLimit: pollRouteRateLimit },
      ...pollRouteHooks,
      schema: {
        params: LobbyCodeParams,
        response: { 200: LobbyView },
      },
    },
    async (request, reply) => {
      const { code } = request.params as { code: string };
      const view = await getLobby(code, db, optionalLobbyToken(request));
      return respondWithEtag(request, reply, view);
    },
  );

  app.post(
    '/api/lobbies/:code/join',
    {
      config: { rateLimit: RATE_LIMITS.write },
      schema: {
        params: LobbyCodeParams,
        body: JoinLobbyBody,
        response: { 201: JoinLobbyResponse },
      },
    },
    async (request, reply) => {
      const { code } = request.params as { code: string };
      const body = request.body as JoinLobbyBody;
      const view = await joinLobby(
        code,
        body,
        db,
        await optionalSessionUserId(request, db),
      );
      reply.code(201);
      return view;
    },
  );

  app.post(
    '/api/lobbies/:code/leave',
    {
      schema: { params: LobbyCodeParams },
    },
    async (request, reply) => {
      const { code } = request.params as { code: string };
      await leaveLobby(code, requireLobbyToken(request), db);
      reply.code(204).send();
    },
  );

  app.delete(
    '/api/lobbies/:code',
    {
      schema: { params: LobbyCodeParams },
    },
    async (request, reply) => {
      const { code } = request.params as { code: string };
      await deleteLobby(code, requireLobbyToken(request), db);
      reply.code(204).send();
    },
  );

  app.post(
    '/api/lobbies/:code/start',
    {
      config: { rateLimit: RATE_LIMITS.standard },
      schema: {
        params: LobbyCodeParams,
        response: { 200: LobbyMatchResponse },
      },
    },
    async (request) => {
      const { code } = request.params as { code: string };
      return startLobbyMatch(
        code,
        requireLobbyToken(request),
        db,
        provider,
        intelligence,
        locate,
      );
    },
  );

  app.get(
    '/api/lobbies/:code/match',
    {
      config: { rateLimit: pollRouteRateLimit },
      ...pollRouteHooks,
      schema: {
        params: LobbyCodeParams,
        response: { 200: LobbyMatchResponse },
      },
    },
    async (request, reply) => {
      const { code } = request.params as { code: string };
      // Run full match resolution (including lazy round/review/rematch timeouts)
      // before computing the ETag so state transitions are never skipped.
      const view = await getLobbyMatch(
        code,
        requireLobbyToken(request),
        db,
        provider,
        intelligence,
        locate,
      );
      return respondWithEtag(request, reply, view);
    },
  );

  app.post(
    '/api/lobbies/:code/continue',
    {
      config: { rateLimit: RATE_LIMITS.read },
      schema: {
        params: LobbyCodeParams,
        response: { 200: LobbyMatchResponse },
      },
    },
    async (request) => {
      const { code } = request.params as { code: string };
      return requestLobbyContinue(
        code,
        requireLobbyToken(request),
        db,
        provider,
        intelligence,
        locate,
      );
    },
  );

  app.post(
    '/api/lobbies/:code/selection',
    {
      config: { rateLimit: RATE_LIMITS.selection },
      schema: {
        params: LobbyCodeParams,
        body: LobbySelectionBody,
      },
    },
    async (request, reply) => {
      const { code } = request.params as { code: string };
      const body = request.body as LobbySelectionBody;
      const selection = 'candidateId' in body
        ? { candidateId: body.candidateId }
        : { lat: body.lat, lon: body.lon };
      await saveLobbySelection(
        code,
        requireLobbyToken(request),
        selection,
        db,
        body.roundId,
      );
      reply.code(204).send();
    },
  );

  app.post(
    '/api/lobbies/:code/rounds/:roundNumber/guess',
    {
      config: { rateLimit: RATE_LIMITS.write },
      schema: {
        params: LobbyRoundParams,
        body: LobbyGuessBody,
        response: { 200: LobbyGuessResponse },
      },
    },
    async (request) => {
      const { code, roundNumber } = request.params as {
        code: string;
        roundNumber: number;
      };
      return submitLobbyGuess(
        code,
        roundNumber,
        requireLobbyToken(request),
        request.body as LobbyGuessBody,
        db,
        provider,
        intelligence,
        locate,
      );
    },
  );

  app.post(
    '/api/lobbies/:code/rounds/:roundNumber/unlock',
    {
      config: { rateLimit: RATE_LIMITS.standard },
      schema: {
        params: LobbyRoundParams,
        response: { 200: LobbyMatchResponse },
      },
    },
    async (request) => {
      const { code, roundNumber } = request.params as {
        code: string;
        roundNumber: number;
      };
      return unlockLobbyExtraData(
        code,
        roundNumber,
        requireLobbyToken(request),
        db,
        provider,
        intelligence,
        locate,
      );
    },
  );

  app.post(
    '/api/lobbies/:code/rounds/:roundNumber/finish',
    {
      config: { rateLimit: RATE_LIMITS.read },
      schema: {
        params: LobbyRoundParams,
        response: { 200: LobbyGuessResponse },
      },
    },
    async (request) => {
      const { code, roundNumber } = request.params as {
        code: string;
        roundNumber: number;
      };
      return finishLobbyRound(
        code,
        roundNumber,
        requireLobbyToken(request),
        db,
        provider,
        intelligence,
        locate,
      );
    },
  );

  app.post(
    '/api/lobbies/:code/rounds/:roundNumber/continue',
    {
      config: { rateLimit: RATE_LIMITS.read },
      schema: {
        params: LobbyRoundParams,
        response: { 200: LobbyMatchResponse },
      },
    },
    async (request) => {
      const { code, roundNumber } = request.params as {
        code: string;
        roundNumber: number;
      };
      return continueLobbyRoundReview(
        code,
        roundNumber,
        requireLobbyToken(request),
        db,
        provider,
        intelligence,
        locate,
      );
    },
  );

  app.get(
    '/api/lobbies/:code/rounds/:roundNumber/intelligence',
    {
      config: { rateLimit: RATE_LIMITS.standard },
      schema: {
        params: LobbyRoundParams,
        response: { 200: IntelligenceResponse },
      },
    },
    async (request, reply) => {
      const { code, roundNumber } = request.params as {
        code: string;
        roundNumber: number;
      };
      reply.header('Cache-Control', 'private, no-store');
      return getLobbyRoundIntelligence(
        code,
        roundNumber,
        requireLobbyToken(request),
        db,
        intelligence,
        locate,
      );
    },
  );
}
