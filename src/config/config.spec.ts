import { describe, expect, it } from 'vitest';

import { parseAllowedCors } from './app.config.js';
import { AuthMode } from './auth-mode.js';
import { createAuthConfig } from './auth.config.js';
import { AppEnvironment, parseEnvironment } from './environment.js';

describe('config helpers', () => {
  it('normalizes trailing slashes and whitespace in ALLOWED_CORS', () => {
    expect(parseAllowedCors(' https://app.example.com/ , http://localhost:3000/// , ')).toEqual([
      'https://app.example.com',
      'http://localhost:3000',
    ]);
  });

  it('rejects default USER_SECRET and missing SESSION_SECRET in production', () => {
    const base = { ...parseEnvironment(), APP_ENV: AppEnvironment.Production };

    expect(() => createAuthConfig({ ...base, USER_SECRET: 'USER_SECRET' }, AuthMode.Jwt)).toThrow(
      /USER_SECRET/,
    );
    expect(() =>
      createAuthConfig(
        { ...base, USER_SECRET: 'strong-secret', SESSION_SECRET: '' },
        AuthMode.Cookie,
      ),
    ).toThrow(/SESSION_SECRET/);

    const valid = createAuthConfig(
      { ...base, USER_SECRET: 'strong-secret', SESSION_SECRET: 'strong-session-secret' },
      AuthMode.Cookie,
    );
    expect(valid.session.cookieName).toBe('__Host-app_session');
    expect(valid.session.secureCookie).toBe(true);
  });
});
