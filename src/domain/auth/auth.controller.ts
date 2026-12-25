import { InjectQueue } from '@nestjs/bullmq';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Queue } from 'bullmq';
import { type Response } from 'express';

import { ApiMyResponse } from '@/api/decorators/api-response.decorator.js';
import { AuthMode } from '@/config/auth-mode.js';
import { type Configuration, configuration } from '@/config/configuration.js';
import { QUEUE } from '@/queue/queue.constants.js';

import { AUTH_JOB } from './auth.jobs.js';
import { AuthService } from './auth.service.js';
import { type AuthenticatedUser, type CookieSessionRequest } from './auth.types.js';
import { User } from './decorators/user.decorator.js';
import { AuthMeResDto, LoginDto, LoginSuccessDto, LogoutResDto } from './dto/login.dto.js';
import { CreateUserDto, UserDto } from './dto/user.dto.js';
import { AppAuthGuard } from './guards/app-auth.guard.js';
import { LocalAuthGuard } from './guards/local-auth.guard.js';
import { SessionService } from './session.service.js';

@Controller('auth')
@ApiTags('Authentication')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly sessionService: SessionService,
    @Inject(configuration.KEY) private readonly config: Configuration,
    @InjectQueue(QUEUE.AUTH_QUEUE) private userQueue: Queue,
    private readonly logger: Logger,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Login with email/password' })
  @UseGuards(LocalAuthGuard)
  @ApiBody({
    type: LoginDto,
  })
  @ApiMyResponse({ status: 200, type: LoginSuccessDto })
  @ApiMyResponse({ status: 401 })
  async login(
    @User() user: Pick<AuthenticatedUser, 'email' | 'id'> & Partial<AuthenticatedUser>,
    @Req() req?: CookieSessionRequest,
    @Res({ passthrough: true }) res?: Response,
  ) {
    if (this.config.auth.mode === AuthMode.Cookie) {
      if (req) {
        this.sessionService.assertOrigin(req.headers, {
          secure: req.secure,
          allowRefererFallback: true,
        });
        const existingToken = this.sessionService.extractCookieToken(req);
        if (existingToken) {
          await this.sessionService.revoke(existingToken);
        }
      }
      const { token, csrfToken } = await this.sessionService.create({
        id: user.id,
        email: user.email,
      });
      if (res) {
        this.sessionService.setSessionCookie(res, token);
      }
      return { user, csrfToken };
    }

    return this.authService.login(user);
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get current authenticated user' })
  @UseGuards(AppAuthGuard)
  @ApiMyResponse({ status: 200, type: AuthMeResDto })
  @ApiMyResponse({ status: 401 })
  me(@User() user: AuthenticatedUser, @Req() req?: CookieSessionRequest) {
    if (this.config.auth.mode === AuthMode.Cookie) {
      return { user, csrfToken: req?.authSession?.csrfToken };
    }

    return { user };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Logout and revoke current session (cookie mode)' })
  @UseGuards(AppAuthGuard)
  @ApiMyResponse({ status: 200, type: LogoutResDto })
  @ApiMyResponse({ status: 401 })
  async logout(
    @Req() req?: CookieSessionRequest,
    @Res({ passthrough: true }) res?: Response,
  ): Promise<{ ok: boolean }> {
    if (this.config.auth.mode === AuthMode.Cookie) {
      if (req?.authSession?.rawToken) {
        await this.sessionService.revoke(req.authSession.rawToken);
      }
      if (res) {
        this.sessionService.clearSessionCookie(res);
      }
    }

    return { ok: true };
  }

  @Post('register')
  @ApiOperation({ summary: 'Register a new user' })
  @ApiBody({ type: CreateUserDto })
  @ApiMyResponse({ status: 201, type: UserDto })
  @ApiMyResponse({ status: 400 })
  async signup(@Body() body: CreateUserDto) {
    const data = await this.authService.saveUser(body);
    const user = this.authService.toAuthenticatedUser(data);

    try {
      await this.userQueue.add(AUTH_JOB.SEND_SIGNUP_EMAIL, user);
    } catch (error) {
      try {
        await this.authService.deleteUser(data.id);
      } catch (rollbackError) {
        this.logger.error('Failed to roll back user registration', rollbackError);
      }
      throw error;
    }

    return user;
  }
}
