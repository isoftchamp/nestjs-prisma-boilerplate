import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { type SignOptions } from 'jsonwebtoken';

import { type Configuration, configuration } from '@/config/configuration.js';

import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AppAuthGuard } from './guards/app-auth.guard.js';
import { SessionService } from './session.service.js';
import { CookieSessionStrategy } from './strategies/cookie-session.strategy.js';
import { JwtStrategy } from './strategies/jwt.strategy.js';
import { LocalStrategy } from './strategies/local.strategy.js';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [configuration.KEY],
      useFactory: async (config: Configuration) => {
        return {
          secret: config.auth.user.secret,
          signOptions: {
            expiresIn: config.auth.user.tokenExpiresIn as SignOptions['expiresIn'],
          },
        };
      },
    }),
  ],
  providers: [
    AuthService,
    SessionService,
    AppAuthGuard,
    LocalStrategy,
    JwtStrategy,
    CookieSessionStrategy,
  ],
  controllers: [AuthController],
  exports: [AuthService, SessionService, AppAuthGuard, JwtModule],
})
export class AuthModule {}
