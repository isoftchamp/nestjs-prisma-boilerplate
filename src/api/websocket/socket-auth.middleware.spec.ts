import { ForbiddenException, type Logger, UnauthorizedException } from '@nestjs/common';
import { type JwtService } from '@nestjs/jwt';
import { describe, expect, it, vi } from 'vitest';

import { AuthMode } from '@/config/auth-mode.js';
import { type Configuration } from '@/config/configuration.js';
import { type AuthService } from '@/domain/auth/auth.service.js';
import { type SessionService } from '@/domain/auth/session.service.js';

import { SocketAuthMiddleware } from './socket-auth.middleware.js';
import { type Socket } from './websocket.types.js';

describe('SocketAuthMiddleware', () => {
  const user = { id: 'user-1', email: 'user@example.com', name: 'User', gender: null };
  const logger = { error: vi.fn(), log: vi.fn() } as unknown as Logger;

  it('authenticates via session cookie and Origin in cookie mode', async () => {
    const config = {
      auth: { mode: AuthMode.Cookie, user: { secret: 'jwt-secret' } },
    } as Configuration;
    const sessionService = {
      assertOrigin: vi.fn(),
      extractCookieToken: vi.fn().mockReturnValue('opaque-token'),
      resolve: vi.fn().mockResolvedValue({
        session: { id: 'sess-1', userId: 'user-1', email: 'user@example.com' },
        csrfToken: 'csrf-1',
        rawToken: 'opaque-token',
      }),
    } as unknown as SessionService;
    const authService = {
      findAuthenticatedUserByEmail: vi.fn().mockResolvedValue(user),
    } as unknown as AuthService;

    const middleware = new SocketAuthMiddleware(
      {} as JwtService,
      config,
      authService,
      sessionService,
      logger,
    );

    const socket = {
      handshake: {
        headers: {
          origin: 'https://web.example.com',
          cookie: '__Host-app_session=opaque-token',
        },
        auth: {},
        secure: true,
      },
    } as unknown as Socket;
    const next = vi.fn();

    await middleware.use(socket, next);

    expect(next).toHaveBeenCalledWith();
    expect(socket.user).toEqual(user);
    expect(socket.sessionId).toBe('sess-1');
  });

  it('rejects mixed Bearer token or disallowed Origin in cookie mode', async () => {
    const config = {
      auth: { mode: AuthMode.Cookie, user: { secret: 'jwt-secret' } },
    } as Configuration;
    const sessionService = {
      assertOrigin: vi.fn().mockImplementation(() => {
        throw new ForbiddenException('Origin not allowed');
      }),
      extractCookieToken: vi.fn(),
    } as unknown as SessionService;

    const middleware = new SocketAuthMiddleware(
      {} as JwtService,
      config,
      {} as AuthService,
      sessionService,
      logger,
    );

    const mixedNext = vi.fn();
    await middleware.use(
      {
        handshake: { headers: { authorization: 'Bearer abc' }, auth: {} },
      } as unknown as Socket,
      mixedNext,
    );
    expect(mixedNext.mock.calls[0][0]).toBeInstanceOf(UnauthorizedException);

    const badOriginNext = vi.fn();
    await middleware.use(
      {
        handshake: { headers: { origin: 'https://evil.example.com' }, auth: {} },
      } as unknown as Socket,
      badOriginNext,
    );
    expect(badOriginNext.mock.calls[0][0]).toBeInstanceOf(UnauthorizedException);
  });

  it('authenticates via Bearer JWT in jwt mode', async () => {
    const config = {
      auth: { mode: AuthMode.Jwt, user: { secret: 'jwt-secret' } },
    } as Configuration;
    const jwtService = {
      verify: vi.fn().mockReturnValue({ email: 'user@example.com', sub: 'user-1' }),
    } as unknown as JwtService;
    const authService = {
      findAuthenticatedUserByEmail: vi.fn().mockResolvedValue(user),
    } as unknown as AuthService;

    const middleware = new SocketAuthMiddleware(
      jwtService,
      config,
      authService,
      {} as SessionService,
      logger,
    );

    const socket = {
      handshake: {
        headers: { authorization: 'Bearer valid-jwt' },
        auth: {},
      },
    } as unknown as Socket;
    const next = vi.fn();

    await middleware.use(socket, next);

    expect(next).toHaveBeenCalledWith();
    expect(socket.user).toEqual(user);
  });
});
