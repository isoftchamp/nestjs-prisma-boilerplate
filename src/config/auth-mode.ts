export enum AuthMode {
  Cookie = 'cookie',
  Jwt = 'jwt',
}

/**
 * Application-level authentication transport contract.
 * - AuthMode.Jwt: stateless Authorization: Bearer JWT tokens
 * - AuthMode.Cookie: Redis-backed opaque HttpOnly session cookies + CSRF protection
 */
export const AUTH_MODE: AuthMode = AuthMode.Jwt;
