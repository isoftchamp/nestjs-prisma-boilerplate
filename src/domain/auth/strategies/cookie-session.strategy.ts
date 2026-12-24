import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport';

import { COOKIE_SESSION_STRATEGY } from '../auth.constants.js';
import { AuthService } from '../auth.service.js';
import { type CookieSessionRequest } from '../auth.types.js';
import { SessionService } from '../session.service.js';

@Injectable()
export class CookieSessionStrategy extends PassportStrategy(Strategy, COOKIE_SESSION_STRATEGY) {
  constructor(
    private readonly sessionService: SessionService,
    private readonly authService: AuthService,
  ) {
    super();
  }

  validate() {
    return null;
  }

  authenticate(request: CookieSessionRequest): void {
    void this.authenticateAsync(request);
  }

  private async authenticateAsync(request: CookieSessionRequest): Promise<void> {
    try {
      if (request.headers?.authorization !== undefined) {
        this.error(
          new UnauthorizedException('Bearer authentication is not allowed in cookie mode'),
        );
        return;
      }

      const rawToken = this.sessionService.extractCookieToken(request);
      if (!rawToken) {
        this.fail(401);
        return;
      }

      const resolved = await this.sessionService.resolve(rawToken, { slide: true });
      if (!resolved) {
        this.error(new UnauthorizedException('Invalid or expired session'));
        return;
      }

      this.sessionService.assertCsrf(resolved, request);

      const user = await this.authService.findAuthenticatedUserByEmail(resolved.session.email);
      if (!user) {
        this.error(new UnauthorizedException('Invalid or expired session'));
        return;
      }

      request.authSession = {
        id: resolved.session.id,
        csrfToken: resolved.csrfToken,
        rawToken: resolved.rawToken,
      };
      this.success(user);
    } catch (error) {
      this.error(
        error instanceof Error ? error : new UnauthorizedException('Authentication failed'),
      );
    }
  }
}
