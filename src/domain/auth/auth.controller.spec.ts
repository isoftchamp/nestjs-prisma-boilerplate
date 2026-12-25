import { type Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { type Queue } from 'bullmq';
import { type Response } from 'express';

import { AuthMode } from '@/config/auth-mode.js';
import { type Configuration } from '@/config/configuration.js';
import { CoreModule } from '@/core.module.js';

import { AuthController } from './auth.controller.js';
import { AuthModule } from './auth.module.js';
import { AuthService } from './auth.service.js';
import { type CookieSessionRequest } from './auth.types.js';
import { GENDER } from './gender.enum.js';
import { type SessionService } from './session.service.js';

describe('AuthController', () => {
  let controller: AuthController;
  let jwtService: JwtService;
  let authService: AuthService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [CoreModule, AuthModule],
    }).compile();

    controller = module.get(AuthController);
    jwtService = module.get(JwtService);
    authService = module.get(AuthService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should be able to login in jwt mode', async () => {
    const payload = await controller.login({
      id: '1',
      email: 'hello@hello.com',
    });
    expect(payload).toBeDefined();
    expect('token' in payload && payload.token).toBeTruthy();
    if ('token' in payload) {
      expect(jwtService.decode(payload.token).email).toEqual('hello@hello.com');
    }
  });

  it('enforces origin, revokes prior session, sets cookie on login, returns csrfToken on me, and revokes on logout in cookie mode', async () => {
    const sessionService = {
      assertOrigin: vi.fn(),
      extractCookieToken: vi.fn().mockReturnValue('prior-token'),
      create: vi.fn().mockResolvedValue({
        token: 'opaque-token',
        csrfToken: 'csrf-token',
        session: { id: 'sess-1' },
      }),
      setSessionCookie: vi.fn(),
      revoke: vi.fn().mockResolvedValue(undefined),
      clearSessionCookie: vi.fn(),
    } as unknown as SessionService;

    const cookieController = new AuthController(
      authService,
      sessionService,
      { auth: { mode: AuthMode.Cookie } } as Configuration,
      {} as Queue,
      {} as Logger,
    );

    const res = {} as Response;
    const loginReq = {
      headers: { origin: 'https://web.example.com', cookie: 'app_session=prior-token' },
      secure: true,
    } as unknown as CookieSessionRequest;
    const user = { id: '1', email: 'hello@hello.com', name: 'hello', gender: GENDER.MALE };
    const loginRes = await cookieController.login(user, loginReq, res);
    expect(loginRes).toEqual({ user, csrfToken: 'csrf-token' });
    expect(sessionService.assertOrigin).toHaveBeenCalled();
    expect(sessionService.revoke).toHaveBeenCalledWith('prior-token');
    expect(sessionService.setSessionCookie).toHaveBeenCalledWith(res, 'opaque-token');

    const req = {
      authSession: { id: 'sess-1', csrfToken: 'csrf-token', rawToken: 'opaque-token' },
    } as CookieSessionRequest;
    expect(cookieController.me(user, req)).toEqual({ user, csrfToken: 'csrf-token' });

    expect(await cookieController.logout(req, res)).toEqual({ ok: true });
    expect(sessionService.revoke).toHaveBeenCalledWith('opaque-token');
    expect(sessionService.clearSessionCookie).toHaveBeenCalledWith(res);
  });

  it('should be able to signup', async () => {
    vi.spyOn(authService, 'saveUser').mockImplementationOnce(async () => ({
      id: '1',
      email: 'hello@hello.com',
      emailEncrypted: 'enc:v1.stub',
      emailHash: 'hash-stub',
      password: 'hello',
      name: 'hello',
      gender: GENDER.MALE,
    }));
    const payload = await controller.signup({
      email: 'hello@hello.com',
      password: 'hello',
      name: 'hello',
    });
    expect(payload).toBeDefined();
    expect(payload.email).toEqual('hello@hello.com');
    expect(payload).not.toHaveProperty('password');
    expect(payload).not.toHaveProperty('emailEncrypted');
    expect(payload).not.toHaveProperty('emailHash');
  });
});
