import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

import { AuthMode } from '@/config/auth-mode.js';
import { type Configuration, configuration } from '@/config/configuration.js';

import { COOKIE_SESSION_STRATEGY } from '../auth.constants.js';

class JwtPassportGuard extends AuthGuard('jwt') {}
class CookieSessionPassportGuard extends AuthGuard(COOKIE_SESSION_STRATEGY) {}

@Injectable()
export class AppAuthGuard implements CanActivate {
  private readonly delegate: CanActivate;

  constructor(@Inject(configuration.KEY) config: Configuration) {
    this.delegate =
      config.auth.mode === AuthMode.Cookie
        ? new CookieSessionPassportGuard()
        : new JwtPassportGuard();
  }

  canActivate(context: ExecutionContext) {
    return this.delegate.canActivate(context);
  }
}
