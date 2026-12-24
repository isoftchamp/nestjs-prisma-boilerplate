import { Inject, Injectable, Logger, NestMiddleware, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { type ExtendedError } from 'socket.io';

import { AuthMode } from '@/config/auth-mode.js';
import { type Configuration, configuration } from '@/config/configuration.js';
import { AuthService } from '@/domain/auth/auth.service.js';
import { SessionService } from '@/domain/auth/session.service.js';
import { LOGGER_CONTEXT } from '@/logging/logger.constants.js';
import { sanitizeLogUrl } from '@/logging/request-log-context.js';

import { Socket } from './websocket.types.js';

@Injectable()
export class SocketAuthMiddleware implements NestMiddleware {
  constructor(
    private readonly jwtService: JwtService,
    @Inject(configuration.KEY) private readonly config: Configuration,
    private readonly authService: AuthService,
    private readonly sessionService: SessionService,
    private readonly logger: Logger,
  ) {}

  async use(socket: Socket, next: (err?: ExtendedError) => void): Promise<void> {
    try {
      if (this.config.auth.mode === AuthMode.Cookie) {
        await this.authenticateCookieSession(socket);
      } else {
        await this.authenticateJwt(socket);
      }
      next();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Socket authentication failed';
      this.logger.error(
        {
          message,
          socket: this.getSocketLogMetadata(socket),
          error: err instanceof Error ? err : undefined,
        },
        err instanceof Error ? err.stack : undefined,
        LOGGER_CONTEXT.GATEWAYS,
      );
      next(new UnauthorizedException());
    }
  }

  private async authenticateCookieSession(socket: Socket): Promise<void> {
    if (
      socket.handshake?.headers?.authorization !== undefined ||
      socket.handshake?.auth?.token !== undefined
    ) {
      throw new UnauthorizedException('Bearer authentication is not allowed in cookie mode');
    }

    this.sessionService.assertOrigin(socket.handshake?.headers, {
      secure: socket.handshake?.secure,
    });

    const rawToken = this.sessionService.extractCookieToken({
      headers: socket.handshake?.headers,
    });
    if (!rawToken) {
      throw new UnauthorizedException('Session cookie is required');
    }

    const resolved = await this.sessionService.resolve(rawToken, { slide: false });
    if (!resolved) {
      throw new UnauthorizedException('Invalid or expired session');
    }

    const user = await this.authService.findAuthenticatedUserByEmail(resolved.session.email);
    if (!user) {
      throw new UnauthorizedException('Invalid or expired session');
    }

    socket.user = user;
    socket.sessionId = resolved.session.id;
  }

  private async authenticateJwt(socket: Socket): Promise<void> {
    const authHeader = socket.handshake?.headers?.authorization;
    const bearerToken =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : undefined;
    const token =
      typeof socket.handshake?.auth?.token === 'string' && socket.handshake.auth.token.trim()
        ? socket.handshake.auth.token.trim()
        : bearerToken;

    if (!token) {
      throw new UnauthorizedException('Authentication token is required');
    }

    const payload = this.jwtService.verify(token, {
      secret: this.config.auth.user.secret,
    });
    const user = await this.authService.findAuthenticatedUserByEmail(payload.email);
    if (!user) {
      throw new UnauthorizedException('Invalid or expired token');
    }

    socket.user = user;
  }

  private getSocketLogMetadata(socket: Socket) {
    const url = socket.handshake?.url;

    return {
      id: socket.id,
      namespace: socket.nsp?.name,
      path: sanitizeLogUrl(url),
      address: socket.handshake?.address,
      origin: socket.handshake?.headers?.origin,
      referer: socket.handshake?.headers?.referer,
      userAgent: socket.handshake?.headers?.['user-agent'],
      transport: socket.conn?.transport?.name,
    };
  }
}
