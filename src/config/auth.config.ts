import { createHmac } from 'node:crypto';

import { AUTH_MODE, AuthMode } from './auth-mode.js';
import { AppEnvironment, DEV_DEFAULTS, type Environment } from './environment.js';

export const createAuthConfig = (environment: Environment, authMode = AUTH_MODE) => {
  if (environment.SESSION_IDLE_TTL_SECONDS > environment.SESSION_MAX_TTL_SECONDS) {
    throw new Error(
      'SESSION_IDLE_TTL_SECONDS must be less than or equal to SESSION_MAX_TTL_SECONDS',
    );
  }
  if (environment.SESSION_SLIDE_THRESHOLD_SECONDS > environment.SESSION_IDLE_TTL_SECONDS) {
    throw new Error(
      'SESSION_SLIDE_THRESHOLD_SECONDS must be less than or equal to SESSION_IDLE_TTL_SECONDS',
    );
  }

  const isLocalHttp =
    environment.APP_ENV === AppEnvironment.Development ||
    environment.APP_ENV === AppEnvironment.Test;

  const explicitSessionSecret = environment.SESSION_SECRET?.trim();
  if (!isLocalHttp) {
    if (environment.USER_SECRET === DEV_DEFAULTS.USER_SECRET) {
      throw new Error('USER_SECRET must be set to a non-default value in staging/production');
    }
    if (authMode === AuthMode.Cookie && !explicitSessionSecret) {
      throw new Error('SESSION_SECRET is required when AUTH_MODE is cookie in staging/production');
    }
  }

  const rawCookieName = environment.SESSION_COOKIE_NAME.trim();
  const cookieName =
    isLocalHttp || rawCookieName.startsWith('__Host-') ? rawCookieName : `__Host-${rawCookieName}`;

  const sessionSecret =
    explicitSessionSecret ||
    createHmac('sha256', environment.USER_SECRET).update('session-pepper:v1').digest('hex');

  const rawAppOrigin = environment.APP_ORIGIN?.trim().replace(/\/+$/, '');

  return {
    mode: authMode,
    user: {
      secret: environment.USER_SECRET,
      tokenExpiresIn: environment.USER_TOKEN_EXPIRE_IN,
      refreshSecret: environment.USER_REFRESH_SECRET,
      refreshTokenExpiresIn: environment.USER_REFRESH_TOKEN_EXPIRE_IN,
    },
    admin: {
      secret: environment.ADMIN_SECRET,
      tokenExpiresIn: environment.ADMIN_TOKEN_EXPIRE_IN,
      refreshSecret: environment.ADMIN_REFRESH_SECRET,
      refreshTokenExpiresIn: environment.ADMIN_REFRESH_TOKEN_EXPIRE_IN,
    },
    session: {
      secret: sessionSecret,
      cookieName,
      secureCookie: !isLocalHttp,
      idleTtlMs: environment.SESSION_IDLE_TTL_SECONDS * 1000,
      maxTtlMs: environment.SESSION_MAX_TTL_SECONDS * 1000,
      slideThresholdMs: environment.SESSION_SLIDE_THRESHOLD_SECONDS * 1000,
      appOrigin: rawAppOrigin || undefined,
    },
  };
};
