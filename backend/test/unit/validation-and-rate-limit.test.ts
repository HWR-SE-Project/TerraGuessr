import { beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import type { PrismaClient } from '@prisma/client';

import { buildApp } from '../../src/app.js';
import type { Env } from '../../src/config/env.js';
import { RATE_LIMITS } from '../../src/config/constants.js';
import { generatePlayerToken, hashPlayerToken } from '../../src/plugins/auth.js';
import { registerErrorHandler } from '../../src/plugins/errorHandler.js';
import { createStrictBodySchemaController } from '../../src/plugins/validation.js';
import { registerAuthRoutes } from '../../src/modules/auth/routes.js';
import { hashSecret } from '../../src/modules/auth/service.js';
import { SESSION_COOKIE_NAME } from '../../src/modules/auth/cookies.js';
import {
  lobbyPollRateLimitKey,
  registerLobbiesRoutes,
} from '../../src/modules/lobbies/routes.js';
import { registerSingleplayerRoutes } from '../../src/modules/singleplayer/routes.js';

function baseEnv(): Env {
  return {
    databaseUrl: 'postgresql://user:pass@localhost:5432/test',
    nodeEnv: 'test',
    port: 3000,
    corsOrigin: false,
    metNoBaseUrl: 'https://api.met.no',
    logLevel: 'silent',
    sessionCookieSecure: false,
    trustProxy: false,
  };
}

describe('PATCH /api/auth/profile displayName validation', () => {
  function authDb(updateMock = vi.fn()) {
    const rawToken = 'valid-session-token';
    const user = {
      id: 'user-1',
      email: 'explorer@example.test',
      passwordHash: 'hash',
      googleSub: null,
      displayName: 'Explorer',
      emailVerifiedAt: new Date(),
      failedLoginAttempts: 0,
      lastFailedLoginAt: null,
      lockedUntil: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const db = {
      authSession: {
        findUnique: vi.fn().mockImplementation(async ({ where }: { where: { tokenHash: string } }) =>
          where.tokenHash === hashSecret(rawToken)
            ? {
                id: 'sess-1',
                userId: user.id,
                tokenHash: where.tokenHash,
                expiresAt: new Date(Date.now() + 60_000),
                lastUsedAt: new Date(),
                createdAt: new Date(),
                user,
              }
            : null,
        ),
        updateMany: vi.fn(),
        deleteMany: vi.fn(),
      },
      user: {
        update: updateMock.mockImplementation(async ({ data }: { data: { displayName: string } }) => ({
          ...user,
          displayName: data.displayName,
        })),
      },
    } as unknown as PrismaClient;
    return { db, cookie: `${SESSION_COOKIE_NAME}=${rawToken}`, updateMock };
  }

  it('rejects whitespace-only and too-short trimmed displayName values with 400', async () => {
    const { db, cookie, updateMock } = authDb();
    const app = Fastify({
      logger: { level: 'silent' },
      schemaController: createStrictBodySchemaController(),
    });
    registerErrorHandler(app);
    registerAuthRoutes(app, { config: baseEnv(), db });

    try {
      for (const displayName of ['   ', '  a  ', '\t\n  ']) {
        const res = await app.inject({
          method: 'PATCH',
          url: '/api/auth/profile',
          headers: { cookie },
          payload: { displayName },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({
          error: { code: 'VALIDATION_ERROR' },
        });
      }
      expect(updateMock).not.toHaveBeenCalled();

      const valid = await app.inject({
        method: 'PATCH',
        url: '/api/auth/profile',
        headers: { cookie },
        payload: { displayName: '  Atlas  ' },
      });
      expect(valid.statusCode).toBe(200);
      expect(valid.json().user.displayName).toBe('Atlas');
      expect(updateMock).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { displayName: 'Atlas' },
      });
    } finally {
      await app.close();
    }
  });
});

describe('Strict JSON body validation (coerceTypes: false on body, kept on params/query)', () => {
  it('rejects { lat: null, lon: null } and string coordinates on lobby /guess and /selection while still coercing :roundNumber', async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const db = { lobby: { findUnique } } as unknown as PrismaClient;
    const app = Fastify({
      logger: { level: 'silent' },
      schemaController: createStrictBodySchemaController(),
    });
    registerErrorHandler(app);
    registerLobbiesRoutes(app, db);

    try {
      for (const payload of [
        { lat: null, lon: null },
        { lat: null, lon: 0 },
        { lat: '48.8', lon: 2.35 },
      ]) {
        const guessRes = await app.inject({
          method: 'POST',
          url: '/api/lobbies/ABC234/rounds/1/guess',
          headers: { 'x-lobby-token': 'tok' },
          payload,
        });
        expect(guessRes.statusCode).toBe(400);
        expect(guessRes.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

        const selRes = await app.inject({
          method: 'POST',
          url: '/api/lobbies/ABC234/selection',
          headers: { 'x-lobby-token': 'tok' },
          payload,
        });
        expect(selRes.statusCode).toBe(400);
        expect(selRes.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
      }

      // Valid numeric body + string path param `:roundNumber` ("1") passes schema validation
      // and reaches the handler (which returns 404 because mocked lobby is null).
      const validReq = await app.inject({
        method: 'POST',
        url: '/api/lobbies/ABC234/rounds/1/guess',
        headers: { 'x-lobby-token': 'tok' },
        payload: { lat: 48.8566, lon: 2.3522 },
      });
      expect(validReq.statusCode).toBe(404);
      expect(findUnique).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('validates POST /api/singleplayer/games body schema and rejects null coords on PUT selection', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'game-1' });
    const db = {
      streetGame: { create, findUnique: vi.fn().mockResolvedValue(null) },
    } as unknown as PrismaClient;
    const app = Fastify({
      logger: { level: 'silent' },
      schemaController: createStrictBodySchemaController(),
    });
    registerErrorHandler(app);
    registerSingleplayerRoutes(app, { db });

    try {
      const invalidDiff = await app.inject({
        method: 'POST',
        url: '/api/singleplayer/games',
        payload: { difficulty: 'expert' },
      });
      expect(invalidDiff.statusCode).toBe(400);
      expect(invalidDiff.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

      const emptyBody = await app.inject({
        method: 'POST',
        url: '/api/singleplayer/games',
      });
      expect(emptyBody.statusCode).toBe(201);

      const emptyObj = await app.inject({
        method: 'POST',
        url: '/api/singleplayer/games',
        payload: {},
      });
      expect(emptyObj.statusCode).toBe(201);

      const validDiff = await app.inject({
        method: 'POST',
        url: '/api/singleplayer/games',
        payload: { difficulty: 'hard' },
      });
      expect(validDiff.statusCode).toBe(201);

      const validFinite = await app.inject({
        method: 'POST',
        url: '/api/singleplayer/games',
        payload: { difficulty: 'easy', roundsTotal: 5 },
      });
      expect(validFinite.statusCode).toBe(201);

      const validEndless = await app.inject({
        method: 'POST',
        url: '/api/singleplayer/games',
        payload: { difficulty: 'easy', roundsTotal: null },
      });
      expect(validEndless.statusCode).toBe(201);

      for (const roundsTotal of [2, 11, 4.5]) {
        const invalidRounds = await app.inject({
          method: 'POST',
          url: '/api/singleplayer/games',
          payload: { difficulty: 'medium', roundsTotal },
        });
        expect(invalidRounds.statusCode).toBe(400);
        expect(invalidRounds.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
      }

      const nullSel = await app.inject({
        method: 'PUT',
        url: '/api/singleplayer/games/game-1/rounds/round-1/selection',
        headers: { 'x-player-token': 'tok' },
        payload: { lat: null, lon: null },
      });
      expect(nullSel.statusCode).toBe(400);
      expect(nullSel.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    } finally {
      await app.close();
    }
  });
});

describe('global baseline rate limiting', () => {
  beforeAll(() => {
    process.env.DATABASE_URL =
      process.env.DATABASE_URL ??
      'postgresql://postgres:postgres@localhost:5432/terraguessr_test';
    process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'silent';
  });

  it('enforces default and per-route rate limits while exempting /api/health and /api/ready', async () => {
    const readyDb = { $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]) };
    const app = await buildApp({ readyDb });

    try {
      // Previously unprotected GET /api/lobbies/:code now carries RATE_LIMITS.poll (180/min)
      // and returns 429 RATE_LIMITED once the budget is exhausted (invalid code format avoids DB).
      let lastLobbyRes;
      for (let i = 0; i <= RATE_LIMITS.poll.max; i += 1) {
        lastLobbyRes = await app.inject({
          method: 'GET',
          url: '/api/lobbies/invalid',
        });
      }
      expect(lastLobbyRes!.statusCode).toBe(429);
      expect(lastLobbyRes!.json()).toMatchObject({
        error: { code: 'RATE_LIMITED' },
      });

      // Previously unprotected GET /api/auth/google carries explicit 20/min rate limit.
      let lastGoogleRes;
      for (let i = 0; i <= 20; i += 1) {
        lastGoogleRes = await app.inject({
          method: 'GET',
          url: '/api/auth/google',
        });
      }
      expect(lastGoogleRes!.statusCode).toBe(429);
      expect(lastGoogleRes!.json()).toMatchObject({
        error: { code: 'RATE_LIMITED' },
      });

      // Global default applies to routes without explicit config.rateLimit (e.g. /api/game-rules).
      const rulesRes = await app.inject({ method: 'GET', url: '/api/game-rules' });
      expect(rulesRes.statusCode).toBe(200);
      expect(Number(rulesRes.headers['x-ratelimit-limit'])).toBe(
        RATE_LIMITS.globalDefault.max,
      );

      // /api/health and /api/ready are explicitly exempt (no rate-limit headers, never 429).
      for (let i = 0; i < 5; i += 1) {
        const health = await app.inject({ method: 'GET', url: '/api/health' });
        expect(health.statusCode).toBe(200);
        expect(health.headers['x-ratelimit-limit']).toBeUndefined();

        const ready = await app.inject({ method: 'GET', url: '/api/ready' });
        expect(ready.statusCode).toBe(200);
        expect(ready.headers['x-ratelimit-limit']).toBeUndefined();
      }
    } finally {
      await app.close();
    }
  });
});

describe('lobby polling rate limiting (token-scoped + IP ceiling)', () => {
  function fakeRequest(ip: string, token?: string): FastifyRequest {
    return {
      ip,
      headers: token === undefined ? {} : { 'x-lobby-token': token },
    } as unknown as FastifyRequest;
  }

  it('keys valid lobby tokens by SHA-256 hash and falls back to normalized IP for missing/invalid headers', () => {
    const token = generatePlayerToken();
    expect(lobbyPollRateLimitKey(fakeRequest('203.0.113.10', token))).toBe(
      `lobby-poll:${hashPlayerToken(token)}`,
    );

    // Missing, blank, short, non-base64url, or oversized headers fall back to IP.
    for (const invalid of [
      undefined,
      '',
      'short',
      'not-a-real-token',
      `${'a'.repeat(40)}!!`,
      'a'.repeat(129),
    ]) {
      expect(lobbyPollRateLimitKey(fakeRequest('::ffff:203.0.113.10', invalid))).toBe(
        '203.0.113.10',
      );
    }
  });

  it('isolates polling quotas for distinct tokens behind a shared NAT IP on both waiting-room and match routes', async () => {
    const readyDb = { $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]) };
    const app = await buildApp({ readyDb });
    const sharedIp = '203.0.113.10';
    const tokenA = generatePlayerToken();
    const tokenB = generatePlayerToken();

    try {
      for (const path of ['/api/lobbies/invalid', '/api/lobbies/invalid/match']) {
        // Player A exhausts their entire 180 req/min polling budget from the shared IP.
        let lastA;
        for (let i = 0; i <= RATE_LIMITS.poll.max; i += 1) {
          lastA = await app.inject({
            method: 'GET',
            url: path,
            remoteAddress: sharedIp,
            headers: { 'x-lobby-token': tokenA },
          });
        }
        expect(lastA!.statusCode).toBe(429);
        expect(lastA!.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
        expect(Number(lastA!.headers['retry-after'])).toBeGreaterThan(0);

        // Player B from the exact same NAT IP still has their full independent budget.
        const firstB = await app.inject({
          method: 'GET',
          url: path,
          remoteAddress: sharedIp,
          headers: { 'x-lobby-token': tokenB },
        });
        expect(firstB.statusCode).toBe(400);
        expect(Number(firstB.headers['x-ratelimit-limit'])).toBe(RATE_LIMITS.poll.max);
        expect(Number(firstB.headers['x-ratelimit-remaining'])).toBe(
          RATE_LIMITS.poll.max - 1,
        );
      }
    } finally {
      await app.close();
    }
  });

  it('forces malformed tokens onto the shared IP fallback bucket', async () => {
    const readyDb = { $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]) };
    const app = await buildApp({ readyDb });
    const ip = '198.51.100.42';

    try {
      let lastRes;
      for (let i = 0; i <= RATE_LIMITS.poll.max; i += 1) {
        lastRes = await app.inject({
          method: 'GET',
          url: '/api/lobbies/invalid',
          remoteAddress: ip,
          // Distinct invalid/short tokens on every request must still share the IP bucket.
          headers: { 'x-lobby-token': `bad-${i}` },
        });
      }
      expect(lastRes!.statusCode).toBe(429);
      expect(lastRes!.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    } finally {
      await app.close();
    }
  });

  it('enforces a coarse per-IP ceiling so rotating random valid-format tokens cannot bypass rate limiting', async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const db = { lobby: { findUnique } } as unknown as PrismaClient;
    const app = Fastify({
      logger: { level: 'silent' },
      schemaController: createStrictBodySchemaController(),
    });
    registerErrorHandler(app);
    await app.register(rateLimit, {
      global: true,
      max: RATE_LIMITS.globalDefault.max,
      timeWindow: RATE_LIMITS.globalDefault.timeWindow,
    });
    registerLobbiesRoutes(app, db, {
      pollIpRateLimit: { max: 5, timeWindow: '1 minute' },
    });

    try {
      const attackerIp = '198.51.100.7';
      for (let i = 0; i < 5; i += 1) {
        const res = await app.inject({
          method: 'GET',
          url: '/api/lobbies/ABC234/match',
          remoteAddress: attackerIp,
          headers: { 'x-lobby-token': generatePlayerToken() },
        });
        expect(res.statusCode).toBe(404);
      }

      // 6th request with yet another random token hits the IP ceiling before reaching the DB.
      const sixth = await app.inject({
        method: 'GET',
        url: '/api/lobbies/ABC234/match',
        remoteAddress: attackerIp,
        headers: { 'x-lobby-token': generatePlayerToken() },
      });
      expect(sixth.statusCode).toBe(429);
      expect(sixth.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
      expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(0);

      // Subsequent requests are rejected immediately in `onRequest` as well.
      const seventh = await app.inject({
        method: 'GET',
        url: '/api/lobbies/ABC234',
        remoteAddress: attackerIp,
        headers: { 'x-lobby-token': generatePlayerToken() },
      });
      expect(seventh.statusCode).toBe(429);
      expect(findUnique).toHaveBeenCalledTimes(5);

      // Another IP is completely unaffected.
      const otherIp = await app.inject({
        method: 'GET',
        url: '/api/lobbies/ABC234/match',
        remoteAddress: '198.51.100.8',
        headers: { 'x-lobby-token': generatePlayerToken() },
      });
      expect(otherIp.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('does not let one over-quota token behind a shared NAT burn the IP ceiling for other players', async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const db = { lobby: { findUnique } } as unknown as PrismaClient;
    const app = Fastify({
      logger: { level: 'silent' },
      schemaController: createStrictBodySchemaController(),
    });
    registerErrorHandler(app);
    await app.register(rateLimit, {
      global: true,
      max: RATE_LIMITS.globalDefault.max,
      timeWindow: RATE_LIMITS.globalDefault.timeWindow,
    });
    registerLobbiesRoutes(app, db, {
      pollIpRateLimit: { max: RATE_LIMITS.poll.max + 10, timeWindow: '1 minute' },
    });

    try {
      const sharedIp = '203.0.113.55';
      const noisyToken = generatePlayerToken();
      const healthyToken = generatePlayerToken();

      // Noisy client sends 50 requests past its per-token limit (230 total).
      for (let i = 0; i < RATE_LIMITS.poll.max + 50; i += 1) {
        await app.inject({
          method: 'GET',
          url: '/api/lobbies/ABC234/match',
          remoteAddress: sharedIp,
          headers: { 'x-lobby-token': noisyToken },
        });
      }

      // Healthy client behind the same NAT can still poll because rejected
      // over-quota requests did not increment the shared IP ceiling.
      const healthy = await app.inject({
        method: 'GET',
        url: '/api/lobbies/ABC234/match',
        remoteAddress: sharedIp,
        headers: { 'x-lobby-token': healthyToken },
      });
      expect(healthy.statusCode).toBe(404);
      expect(Number(healthy.headers['x-ratelimit-remaining'])).toBe(
        RATE_LIMITS.poll.max - 1,
      );
    } finally {
      await app.close();
    }
  });
});
