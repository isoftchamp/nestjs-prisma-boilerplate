import { Inject, Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { type User } from '@prisma/client';
import { ExtractJwt, Strategy } from 'passport-jwt';

import { type Configuration, configuration } from '@/config/configuration.js';

import { AuthService } from '../auth.service.js';
import { type AuthenticatedUser } from '../auth.types.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly authService: AuthService,
    @Inject(configuration.KEY) config: Configuration,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.auth.user.secret,
    });
  }

  async validate(payload: Pick<User, 'email'>): Promise<AuthenticatedUser | null> {
    return await this.authService.findAuthenticatedUserByEmail(payload.email);
  }
}
