import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { type Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthMode } from '@/config/auth-mode.js';
import { type Configuration } from '@/config/configuration.js';
import { type RedisResourcesService } from '@/redis/redis-resources.service.js';

import { CSRF_HEADER_NAME } from './auth.constants.js';
import { SessionService, parseUniqueCookieValue } from './session.service.js';

function createMockRedis() {
  const kv = new Map<string, { value: string; expiresAt: number }>();
  const zsets = new Map<string, Map<string, number>>();

  return {
    kv,
    zsets,
    set: vi.fn(async (key: string, value: string, _mode: string, ttlMs: number) => {
      kv.set(key, { value, expiresAt: Date.now() + ttlMs });
      return 'OK';
    }),
    get: vi.fn(async (key: string) => {
      const entry = kv.get(key);
      if (!entry) {
        return null;
      }
      if (Date.now() >= entry.expiresAt) {
        kv.delete(key);
        return null;
      }
      return entry.value;
    }),
    del: vi.fn(async (key: string) => {
      kv.delete(key);
      zsets.delete(key);
      return 1;
    }),
    zadd: vi.fn(async (key: string, score: number, member: string) => {
      let zset = zsets.get(key);
      if (!zset) {
        zset = new Map();
        zsets.set(key, zset);
      }
      zset.set(member, score);
      return 1;
    }),
    zrem: vi.fn(async (key: string, member: string) => {
      zsets.get(key)?.delete(member);
      return 1;
    }),
    zremrangebyscore: vi.fn(async (key: string, _min: string, max: number) => {
      const zset = zsets.get(key);
      if (!zset) {
        return 0;
      }
      let removed = 0;
      for (const [member, score] of zset.entries()) {
        if (score <= max) {
          zset.delete(member);
          removed++;
        }
      }
      return removed;
    }),
    zrange: vi.fn(async (key: string) => Array.from(zsets.get(key)?.keys() ?? [])),
    pexpire: vi.fn(async () => 1),
  };
}

function createConfig(overrides?: {
  secureCookie?: boolean;
  cookieName?: string;
  idleTtlMs?: number;
  maxTtlMs?: number;
  slideThresholdMs?: number;
  appOrigin?: string;
  allowedCors?: string[];
}): Configuration {
  return {
    app: {
      name: 'test-app',
      environment: 'test',
      allowedCors: overrides?.allowedCors ?? ['https://web.example.com'],
    },
    redis: {
      keyPrefix: '{test-app}:test',
    },
    auth: {
      mode: AuthMode.Cookie,
      session: {
        secret: 'test-session-secret',
        cookieName: overrides?.cookieName ?? '__Host-app_session',
        secureCookie: overrides?.secureCookie ?? true,
        idleTtlMs: overrides?.idleTtlMs ?? 60_000,
        maxTtlMs: overrides?.maxTtlMs ?? 120_000,
        slideThresholdMs: overrides?.slideThresholdMs ?? 10_000,
        appOrigin: overrides?.appOrigin,
      },
    },
  } as unknown as Configuration;
}

describe('SessionService', () => {
  let redis: ReturnType<typeof createMockRedis>;
  let service: SessionService;

  beforeEach(() => {
    redis = createMockRedis();
    const redisResources = {
      getSessionClient: () => redis,
    } as unknown as RedisResourcesService;
    service = new SessionService(createConfig(), redisResources);
  });

  it('stores opaque sessions under an HMAC-hashed key and resolves with deterministic CSRF token', async () => {
    const created = await service.create({ id: 'user-1', email: 'user@example.com' });

    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const storedKeys = Array.from(redis.kv.keys());
    expect(storedKeys).toHaveLength(1);
    expect(storedKeys[0]).not.toContain(created.token);

    const resolved = await service.resolve(created.token);
    expect(resolved?.session.userId).toBe('user-1');
    expect(resolved?.csrfToken).toBe(created.csrfToken);
  });

  it('slides TTL after threshold and enforces absolute maxExpiresAt', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const created = await service.create({ id: 'user-1', email: 'user@example.com' });

      // Advance past slideThresholdMs (10s): should extend TTL
      vi.advanceTimersByTime(15_000);
      const slid = await service.resolve(created.token);
      expect(slid).not.toBeNull();
      expect(redis.set).toHaveBeenCalledTimes(2);

      // Advance past maxTtlMs (120s): session must be rejected and purged
      vi.advanceTimersByTime(110_000);
      const expired = await service.resolve(created.token);
      expect(expired).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('revokes a single session and revokes all sessions for a user', async () => {
    const s1 = await service.create({ id: 'user-1', email: 'user@example.com' });
    const s2 = await service.create({ id: 'user-1', email: 'user@example.com' });
    const s3 = await service.create({ id: 'user-1', email: 'user@example.com' });

    await service.revoke(s1.token);
    expect(await service.resolve(s1.token)).toBeNull();
    expect(await service.resolve(s2.token)).not.toBeNull();

    await service.revokeAllForUser('user-1');
    expect(await service.resolve(s2.token)).toBeNull();
    expect(await service.resolve(s3.token)).toBeNull();
  });

  it('enforces Origin, Sec-Fetch-Site, and X-CSRF-Token on mutating requests', async () => {
    const created = await service.create({ id: 'user-1', email: 'user@example.com' });
    const resolved = (await service.resolve(created.token))!;

    // Safe GET bypasses CSRF
    expect(() => service.assertCsrf(resolved, { method: 'GET', headers: {} })).not.toThrow();

    // Valid POST with allowed origin and matching CSRF succeeds
    expect(() =>
      service.assertCsrf(resolved, {
        method: 'POST',
        headers: {
          origin: 'https://web.example.com',
          [CSRF_HEADER_NAME]: resolved.csrfToken,
        },
      }),
    ).not.toThrow();

    // Disallowed origin rejected even with spoofed X-Forwarded-Host
    expect(() =>
      service.assertCsrf(resolved, {
        method: 'POST',
        headers: {
          origin: 'https://evil.example.com',
          'x-forwarded-host': 'evil.example.com',
          'x-forwarded-proto': 'https',
          [CSRF_HEADER_NAME]: resolved.csrfToken,
        },
      }),
    ).toThrow(ForbiddenException);

    // Cross-site Sec-Fetch-Site rejected
    expect(() =>
      service.assertCsrf(resolved, {
        method: 'POST',
        headers: {
          origin: 'https://web.example.com',
          'sec-fetch-site': 'cross-site',
          [CSRF_HEADER_NAME]: resolved.csrfToken,
        },
      }),
    ).toThrow(ForbiddenException);

    // Missing or wrong CSRF token rejected
    expect(() =>
      service.assertCsrf(resolved, {
        method: 'POST',
        headers: {
          origin: 'https://web.example.com',
          [CSRF_HEADER_NAME]: 'wrong-token',
        },
      }),
    ).toThrow(ForbiddenException);
  });

  it('rejects duplicate session cookies and sets HttpOnly cookie flags', () => {
    expect(
      parseUniqueCookieValue('__Host-app_session=a; __Host-app_session=b', '__Host-app_session'),
    ).toBeNull();
    expect(parseUniqueCookieValue('other=1; __Host-app_session=valid', '__Host-app_session')).toBe(
      'valid',
    );

    const res = {
      cookie: vi.fn(),
      clearCookie: vi.fn(),
    } as unknown as Response;

    service.setSessionCookie(res, 'tok');
    expect(res.cookie).toHaveBeenCalledWith('__Host-app_session', 'tok', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 120_000,
    });

    service.clearSessionCookie(res);
    expect(res.clearCookie).toHaveBeenCalledWith('__Host-app_session', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });
  });

  it('prunes expired user session hashes on create and maps Redis outages to 503', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      await service.create({ id: 'user-1', email: 'user@example.com' });
      vi.advanceTimersByTime(130_000);
      await service.create({ id: 'user-1', email: 'user@example.com' });

      const userSet = redis.zsets.get('{test-app}:test:user_sess:user-1');
      expect(userSet?.size).toBe(1);
    } finally {
      vi.useRealTimers();
    }

    redis.get.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(service.resolve('a'.repeat(43))).rejects.toThrow(ServiceUnavailableException);
  });
});
