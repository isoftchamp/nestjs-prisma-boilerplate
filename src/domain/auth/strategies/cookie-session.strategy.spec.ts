import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { type AuthService } from '../auth.service.js';
import { type CookieSessionRequest } from '../auth.types.js';
import { type SessionService } from '../session.service.js';
import { CookieSessionStrategy } from './cookie-session.strategy.js';

function runStrategy(strategy: CookieSessionStrategy, request: CookieSessionRequest) {
  return new Promise<{ status: 'success' | 'fail' | 'error'; value: unknown }>((resolve) => {
    const instance = Object.create(strategy) as CookieSessionStrategy & {
      success: (user: unknown) => void;
      fail: (challenge: unknown) => void;
      error: (err: unknown) => void;
    };
    instance.success = (user) => resolve({ status: 'success', value: user });
    instance.fail = (challenge) => resolve({ status: 'fail', value: challenge });
    instance.error = (err) => resolve({ status: 'error', value: err });
    instance.authenticate(request);
  });
}

describe('CookieSessionStrategy', () => {
  const user = {
    id: 'user-1',
    email: 'user@example.com',
    name: 'User',
    gender: null,
  };

  it('authenticates valid session cookie and attaches request.authSession', async () => {
    const sessionService = {
      extractCookieToken: vi.fn().mockReturnValue('opaque-token'),
      resolve: vi.fn().mockResolvedValue({
        session: { id: 'sess-1', userId: 'user-1', email: 'user@example.com' },
        csrfToken: 'csrf-1',
        rawToken: 'opaque-token',
      }),
      assertCsrf: vi.fn(),
    } as unknown as SessionService;
    const authService = {
      findAuthenticatedUserByEmail: vi.fn().mockResolvedValue(user),
    } as unknown as AuthService;

    const strategy = new CookieSessionStrategy(sessionService, authService);
    const req = { method: 'GET', headers: {} } as CookieSessionRequest;
    const outcome = await runStrategy(strategy, req);

    expect(outcome).toEqual({ status: 'success', value: user });
    expect(req.authSession).toEqual({
      id: 'sess-1',
      csrfToken: 'csrf-1',
      rawToken: 'opaque-token',
    });
  });

  it('rejects requests mixing Authorization header in cookie mode', async () => {
    const sessionService = {
      extractCookieToken: vi.fn(),
    } as unknown as SessionService;
    const authService = {} as AuthService;

    const strategy = new CookieSessionStrategy(sessionService, authService);
    const req = {
      method: 'GET',
      headers: { authorization: 'Bearer some-jwt' },
    } as CookieSessionRequest;
    const outcome = await runStrategy(strategy, req);

    expect(outcome.status).toBe('error');
    expect(outcome.value).toBeInstanceOf(UnauthorizedException);
    expect(sessionService.extractCookieToken).not.toHaveBeenCalled();
  });

  it('propagates ForbiddenException when CSRF validation fails on mutations', async () => {
    const sessionService = {
      extractCookieToken: vi.fn().mockReturnValue('opaque-token'),
      resolve: vi.fn().mockResolvedValue({
        session: { id: 'sess-1', userId: 'user-1', email: 'user@example.com' },
        csrfToken: 'csrf-1',
        rawToken: 'opaque-token',
      }),
      assertCsrf: vi.fn().mockImplementation(() => {
        throw new ForbiddenException('CSRF validation failed');
      }),
    } as unknown as SessionService;
    const authService = {
      findAuthenticatedUserByEmail: vi.fn(),
    } as unknown as AuthService;

    const strategy = new CookieSessionStrategy(sessionService, authService);
    const req = { method: 'POST', headers: {} } as CookieSessionRequest;
    const outcome = await runStrategy(strategy, req);

    expect(outcome.status).toBe('error');
    expect(outcome.value).toBeInstanceOf(ForbiddenException);
    expect(authService.findAuthenticatedUserByEmail).not.toHaveBeenCalled();
  });
});
