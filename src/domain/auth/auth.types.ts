import { type User } from '@prisma/client';
import { type Request } from 'express';

export type AuthenticatedUser = Omit<User, 'password' | 'emailEncrypted' | 'emailHash'>;

export type SessionRecord = {
  id: string;
  userId: string;
  email: string;
  authenticatedAt: number;
  lastTouchedAt: number;
  maxExpiresAt: number;
};

export type ResolvedSession = {
  session: SessionRecord;
  csrfToken: string;
  rawToken: string;
};

export type RequestAuthSession = {
  id: string;
  csrfToken: string;
  rawToken: string;
};

export type CookieSessionRequest = Request & {
  authSession?: RequestAuthSession;
};
