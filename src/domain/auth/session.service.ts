import {
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import { type Configuration, configuration } from '@/config/configuration.js';
import { RedisResourcesService } from '@/redis/redis-resources.service.js';

import { CSRF_ERROR_CODE, CSRF_HEADER_NAME } from './auth.constants.js';
import { type ResolvedSession, type SessionRecord } from './auth.types.js';

const OPAQUE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

type HeaderMap = Record<string, string | string[] | undefined>;

@Injectable()
export class SessionService {
  private readonly keyPrefix: string;

  constructor(
    @Inject(configuration.KEY) private readonly config: Configuration,
    private readonly redisResources: RedisResourcesService,
  ) {
    this.keyPrefix = `{${config.app.name}}:${config.app.environment}`;
  }

  getCookieName(): string {
    return this.config.auth.session.cookieName;
  }

  async create(user: {
    id: string;
    email: string;
  }): Promise<{ token: string; session: SessionRecord; csrfToken: string }> {
    const { idleTtlMs, maxTtlMs } = this.config.auth.session;
    const now = Date.now();
    const ttlMs = Math.min(idleTtlMs, maxTtlMs);
    const token = randomBytes(32).toString('base64url');
    const tokenHash = this.hashToken(token);

    const session: SessionRecord = {
      id: randomUUID(),
      userId: user.id,
      email: user.email,
      authenticatedAt: now,
      lastTouchedAt: now,
      maxExpiresAt: now + maxTtlMs,
    };

    const client = this.redisResources.getSessionClient();
    const userKey = this.userSessionsKey(user.id);
    await this.runRedisOperation(async () => {
      await client.set(this.sessionKey(tokenHash), JSON.stringify(session), 'PX', ttlMs);
      await client.zremrangebyscore(userKey, '-inf', now);
      await client.zadd(userKey, session.maxExpiresAt, tokenHash);
      await client.pexpire(userKey, maxTtlMs);
    });

    return {
      token,
      session,
      csrfToken: this.deriveCsrfToken(session),
    };
  }

  async resolve(rawToken: unknown, options?: { slide?: boolean }): Promise<ResolvedSession | null> {
    if (typeof rawToken !== 'string' || !OPAQUE_TOKEN_PATTERN.test(rawToken)) {
      return null;
    }

    const tokenHash = this.hashToken(rawToken);
    const key = this.sessionKey(tokenHash);
    const client = this.redisResources.getSessionClient();
    const raw = await this.runRedisOperation(() => client.get(key));
    if (!raw) {
      return null;
    }

    const session = this.parseSessionRecord(raw);
    if (!session) {
      await this.runRedisOperation(() => client.del(key));
      return null;
    }

    const now = Date.now();
    if (now >= session.maxExpiresAt) {
      await this.runRedisOperation(async () => {
        await client.del(key);
        await client.zrem(this.userSessionsKey(session.userId), tokenHash);
      });
      return null;
    }

    const { idleTtlMs, slideThresholdMs } = this.config.auth.session;
    if (options?.slide !== false && now - session.lastTouchedAt >= slideThresholdMs) {
      const nextTtlMs = Math.min(idleTtlMs, session.maxExpiresAt - now);
      if (nextTtlMs > 0) {
        session.lastTouchedAt = now;
        await this.runRedisOperation(() =>
          client.set(key, JSON.stringify(session), 'PX', nextTtlMs),
        );
      }
    }

    return {
      session,
      csrfToken: this.deriveCsrfToken(session),
      rawToken,
    };
  }

  async revoke(rawToken: string): Promise<void> {
    if (!OPAQUE_TOKEN_PATTERN.test(rawToken)) {
      return;
    }

    const tokenHash = this.hashToken(rawToken);
    const key = this.sessionKey(tokenHash);
    const client = this.redisResources.getSessionClient();
    await this.runRedisOperation(async () => {
      const raw = await client.get(key);
      await client.del(key);

      const session = raw ? this.parseSessionRecord(raw) : null;
      if (session) {
        await client.zrem(this.userSessionsKey(session.userId), tokenHash);
      }
    });
  }

  async revokeAllForUser(userId: string): Promise<void> {
    const client = this.redisResources.getSessionClient();
    const userKey = this.userSessionsKey(userId);
    await this.runRedisOperation(async () => {
      const tokenHashes = await client.zrange(userKey, '0', '-1');

      for (const tokenHash of tokenHashes) {
        await client.del(this.sessionKey(tokenHash));
      }
      await client.del(userKey);
    });
  }

  setSessionCookie(res: Response, token: string): void {
    const { cookieName, secureCookie, maxTtlMs } = this.config.auth.session;
    res.cookie(cookieName, token, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: 'lax',
      path: '/',
      maxAge: maxTtlMs,
    });
  }

  clearSessionCookie(res: Response): void {
    const { cookieName, secureCookie } = this.config.auth.session;
    res.clearCookie(cookieName, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: 'lax',
      path: '/',
    });
  }

  extractCookieToken(request: {
    cookies?: Record<string, unknown>;
    headers?: HeaderMap;
  }): string | null {
    const cookieName = this.getCookieName();
    const rawCookieHeader = firstHeaderValue(request.headers?.cookie);
    if (rawCookieHeader) {
      return parseUniqueCookieValue(rawCookieHeader, cookieName);
    }

    const parsedCookie = request.cookies?.[cookieName];
    return typeof parsedCookie === 'string' && parsedCookie.trim() ? parsedCookie.trim() : null;
  }

  assertCsrf(
    resolved: ResolvedSession,
    request: Pick<Request, 'method' | 'headers'> & { secure?: boolean },
  ): void {
    const method = (request.method || 'GET').toUpperCase();
    if (SAFE_HTTP_METHODS.has(method)) {
      return;
    }

    this.assertOrigin(request.headers, {
      secure: request.secure,
      allowRefererFallback: true,
    });

    const providedToken = firstHeaderValue(request.headers[CSRF_HEADER_NAME]);
    if (!providedToken || !safeEqual(providedToken, resolved.csrfToken)) {
      throw new ForbiddenException({
        code: CSRF_ERROR_CODE,
        message: 'CSRF validation failed',
      });
    }
  }

  assertOrigin(
    headers: HeaderMap | undefined,
    options?: { secure?: boolean; allowRefererFallback?: boolean },
  ): void {
    const secFetchSite = firstHeaderValue(headers?.['sec-fetch-site'])?.toLowerCase();
    if (secFetchSite === 'cross-site') {
      throw new ForbiddenException('Cross-site request rejected');
    }

    const rawOrigin = firstHeaderValue(headers?.origin);
    const rawReferer = options?.allowRefererFallback
      ? firstHeaderValue(headers?.referer)
      : undefined;
    const candidateOrigin = parseOrigin(rawOrigin ?? rawReferer);
    if (!candidateOrigin) {
      throw new ForbiddenException('Request origin is required');
    }

    const allowedOrigins = this.buildAllowedOrigins(headers, options?.secure);
    if (!allowedOrigins.has(candidateOrigin)) {
      throw new ForbiddenException('Request origin is not allowed');
    }
  }

  private buildAllowedOrigins(headers: HeaderMap | undefined, secure?: boolean): Set<string> {
    const allowed = new Set<string>();

    if (this.config.auth.session.appOrigin) {
      const origin = parseOrigin(this.config.auth.session.appOrigin);
      if (origin) {
        allowed.add(origin);
      }
    }

    for (const corsOrigin of this.config.app.allowedCors) {
      const origin = parseOrigin(corsOrigin);
      if (origin) {
        allowed.add(origin);
      }
    }

    if (allowed.size > 0) {
      return allowed;
    }

    const host = firstHeaderValue(headers?.host);
    if (host) {
      const protocol = secure ? 'https' : 'http';
      const sameOrigin = parseOrigin(`${protocol}://${host}`);
      if (sameOrigin) {
        allowed.add(sameOrigin);
      }
    }

    return allowed;
  }

  private async runRedisOperation<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      throw new ServiceUnavailableException('Session store is unavailable');
    }
  }

  private hashToken(rawToken: string): string {
    return createHmac('sha256', this.config.auth.session.secret)
      .update(rawToken)
      .digest('base64url');
  }

  private deriveCsrfToken(session: SessionRecord): string {
    return createHmac('sha256', this.config.auth.session.secret)
      .update(`csrf:v1:${session.id}:${session.userId}:${session.authenticatedAt}`)
      .digest('base64url');
  }

  private sessionKey(tokenHash: string): string {
    return `${this.keyPrefix}:sess:${tokenHash}`;
  }

  private userSessionsKey(userId: string): string {
    return `${this.keyPrefix}:user_sess:${userId}`;
  }

  private parseSessionRecord(raw: string): SessionRecord | null {
    try {
      const parsed = JSON.parse(raw) as Partial<SessionRecord>;
      if (
        typeof parsed.id === 'string' &&
        typeof parsed.userId === 'string' &&
        typeof parsed.email === 'string' &&
        typeof parsed.authenticatedAt === 'number' &&
        typeof parsed.lastTouchedAt === 'number' &&
        typeof parsed.maxExpiresAt === 'number'
      ) {
        return parsed as SessionRecord;
      }
    } catch {
      return null;
    }

    return null;
  }
}

export function parseUniqueCookieValue(cookieHeader: string, cookieName: string): string | null {
  const matches: string[] = [];

  for (const part of cookieHeader.split(';')) {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex <= 0) {
      continue;
    }
    const name = part.slice(0, separatorIndex).trim();
    if (name !== cookieName) {
      continue;
    }
    const rawValue = part.slice(separatorIndex + 1).trim();
    try {
      matches.push(decodeURIComponent(rawValue));
    } catch {
      return null;
    }
  }

  return matches.length === 1 && matches[0] ? matches[0] : null;
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0]?.trim() || undefined;
  }
  if (typeof value === 'string') {
    return value.trim() || undefined;
  }
  return undefined;
}

function parseOrigin(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function safeEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left);
  const rightBuf = Buffer.from(right);
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return timingSafeEqual(leftBuf, rightBuf);
}
