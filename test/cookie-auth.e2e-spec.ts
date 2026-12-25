import { getQueueToken } from '@nestjs/bullmq';
import { type INestApplication, Logger } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { vi } from 'vitest';

import { AuthMode } from '@/config/auth-mode.js';
import { type Configuration, configuration } from '@/config/configuration.js';
import { CSRF_ERROR_CODE, CSRF_HEADER_NAME } from '@/domain/auth/auth.constants.js';
import { AuthController } from '@/domain/auth/auth.controller.js';
import { AuthService } from '@/domain/auth/auth.service.js';
import { AppAuthGuard } from '@/domain/auth/guards/app-auth.guard.js';
import { SessionService } from '@/domain/auth/session.service.js';
import { CookieSessionStrategy } from '@/domain/auth/strategies/cookie-session.strategy.js';
import { LocalStrategy } from '@/domain/auth/strategies/local.strategy.js';
import { QUEUE } from '@/queue/queue.constants.js';
import { RedisResourcesService } from '@/redis/redis-resources.service.js';

vi.setConfig({ testTimeout: 30000 });

function createInMemoryRedis() {
  const kv = new Map<string, { value: string; expiresAt: number }>();
  const zsets = new Map<string, Map<string, number>>();

  return {
    set: async (key: string, value: string, _mode: string, ttlMs: number) => {
      kv.set(key, { value, expiresAt: Date.now() + ttlMs });
      return 'OK';
    },
    get: async (key: string) => {
      const entry = kv.get(key);
      if (!entry || Date.now() >= entry.expiresAt) {
        kv.delete(key);
        return null;
      }
      return entry.value;
    },
    del: async (key: string) => {
      kv.delete(key);
      zsets.delete(key);
      return 1;
    },
    zadd: async (key: string, score: number, member: string) => {
      let zset = zsets.get(key);
      if (!zset) {
        zset = new Map();
        zsets.set(key, zset);
      }
      zset.set(member, score);
      return 1;
    },
    zrem: async (key: string, member: string) => {
      zsets.get(key)?.delete(member);
      return 1;
    },
    zremrangebyscore: async (key: string, _min: string, max: number) => {
      const zset = zsets.get(key);
      if (!zset) {
        return 0;
      }
      for (const [member, score] of zset.entries()) {
        if (score <= max) {
          zset.delete(member);
        }
      }
      return 0;
    },
    zrange: async (key: string) => Array.from(zsets.get(key)?.keys() ?? []),
    pexpire: async () => 1,
  };
}

describe('Cookie Session Auth (e2e)', () => {
  let app: INestApplication;
  const mockUser = {
    id: 'user-1',
    email: 'alice@example.com',
    name: 'Alice',
    gender: null,
  };

  beforeAll(async () => {
    const redis = createInMemoryRedis();
    const config = {
      app: {
        name: 'test-app',
        environment: 'test',
        allowedCors: ['https://web.example.com'],
      },
      redis: {
        keyPrefix: '{test-app}:test',
      },
      auth: {
        mode: AuthMode.Cookie,
        session: {
          secret: 'e2e-session-secret',
          cookieName: 'app_session',
          secureCookie: false,
          idleTtlMs: 60_000,
          maxTtlMs: 300_000,
          slideThresholdMs: 10_000,
          appOrigin: 'https://web.example.com',
        },
      },
    } as unknown as Configuration;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [AuthController],
      providers: [
        { provide: configuration.KEY, useValue: config },
        { provide: RedisResourcesService, useValue: { getSessionClient: () => redis } },
        {
          provide: AuthService,
          useValue: {
            validateUser: vi.fn(async ({ email, password }: { email: string; password: string }) =>
              email === mockUser.email && password === 'secret' ? mockUser : null,
            ),
            findAuthenticatedUserByEmail: vi.fn(async (email: string) =>
              email === mockUser.email ? mockUser : null,
            ),
          },
        },
        { provide: getQueueToken(QUEUE.AUTH_QUEUE), useValue: { add: vi.fn() } },
        { provide: Logger, useValue: { log: vi.fn(), error: vi.fn() } },
        SessionService,
        AppAuthGuard,
        LocalStrategy,
        CookieSessionStrategy,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('completes login -> me -> CSRF-protected logout -> revoked cookie rejection', async () => {
    // Disallowed origin rejected on login (Login CSRF defense)
    await request(app.getHttpServer())
      .post('/auth/login')
      .set('Origin', 'https://evil.example.com')
      .send({ email: mockUser.email, password: 'secret' })
      .expect(403);

    // Valid login sets HttpOnly cookie and Cache-Control: no-store
    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Origin', 'https://web.example.com')
      .send({ email: mockUser.email, password: 'secret' })
      .expect(200);

    expect(loginRes.headers['cache-control']).toBe('no-store');
    expect(loginRes.body.user).toEqual(mockUser);
    expect(typeof loginRes.body.csrfToken).toBe('string');

    const setCookies = loginRes.headers['set-cookie'] as unknown as string[];
    expect(setCookies).toBeDefined();
    expect(setCookies[0]).toContain('app_session=');
    expect(setCookies[0]).toContain('HttpOnly');
    expect(setCookies[0]).toContain('SameSite=Lax');

    const cookieHeader = setCookies[0].split(';')[0];
    const csrfToken = loginRes.body.csrfToken as string;

    // GET /auth/me succeeds with cookie
    const meRes = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookieHeader)
      .expect(200);

    expect(meRes.headers['cache-control']).toBe('no-store');
    expect(meRes.body).toEqual({ user: mockUser, csrfToken });

    // Mixing Authorization header with cookie is rejected
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookieHeader)
      .set('Authorization', 'Bearer some-jwt')
      .expect(401);

    // POST /auth/logout without X-CSRF-Token is rejected with 403
    const badCsrfRes = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Origin', 'https://web.example.com')
      .set('Cookie', cookieHeader)
      .expect(403);
    expect(badCsrfRes.body.code).toBe(CSRF_ERROR_CODE);

    // POST /auth/logout with valid Origin + X-CSRF-Token succeeds and revokes session
    await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Origin', 'https://web.example.com')
      .set(CSRF_HEADER_NAME, csrfToken)
      .set('Cookie', cookieHeader)
      .expect(200, { ok: true });

    // Revoked cookie is immediately rejected on subsequent requests
    await request(app.getHttpServer()).get('/auth/me').set('Cookie', cookieHeader).expect(401);
  });
});
