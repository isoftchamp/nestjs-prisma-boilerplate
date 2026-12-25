import { describe, expect, it } from 'vitest';

import { parseAllowedCors } from './app.config.js';
import { AuthMode } from './auth-mode.js';
import { createAuthConfig } from './auth.config.js';
import { AppEnvironment, KmsProvider, parseEnvironment } from './environment.js';
import { createKmsConfig } from './kms.config.js';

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

  it('rejects local KMS provider and default BLIND_INDEX_KEY in production', () => {
    const base = { ...parseEnvironment(), APP_ENV: AppEnvironment.Production };

    expect(() => createKmsConfig({ ...base, KMS_PROVIDER: KmsProvider.Local })).toThrow(
      /KMS_PROVIDER=local/,
    );
    expect(() => createKmsConfig({ ...base, KMS_PROVIDER: KmsProvider.Gcp })).toThrow(
      /BLIND_INDEX_KEY/,
    );

    const valid = createKmsConfig({
      ...base,
      KMS_PROVIDER: KmsProvider.Gcp,
      KMS_GCP_KEY_NAME: 'projects/p/locations/l/keyRings/r/cryptoKeys/k',
      BLIND_INDEX_KEY: 'strong-prod-blind-index-key',
    });
    expect(valid.provider).toBe(KmsProvider.Gcp);
  });

  it('rejects dev default env values in non-dev (stg/prd) runtimes via parseEnvironment', () => {
    const validPrdEnv = {
      APP_NAME: 'my-prod-service',
      APP_ENV: AppEnvironment.Production,
      USER_SECRET: 'prod-user-secret',
      USER_REFRESH_SECRET: 'prod-user-refresh-secret',
      ADMIN_SECRET: 'prod-admin-secret',
      ADMIN_REFRESH_SECRET: 'prod-admin-refresh-secret',
      DATABASE_URL: 'mongodb://mongo.internal:27017/app?replicaSet=rs0',
      REDIS_URL: 'redis://redis.internal:6379',
      BLIND_INDEX_KEY: 'prod-blind-index-key-value',
      KMS_PROVIDER: KmsProvider.OpenBao,
      KMS_OPENBAO_ADDR: 'https://openbao.internal:8200',
      KMS_OPENBAO_TOKEN: 's.prod-token',
      KMS_OPENBAO_KEY_NAME: 'my-prod-service-kek',
    };

    expect(parseEnvironment(validPrdEnv).KMS_PROVIDER).toBe(KmsProvider.OpenBao);
    expect(
      parseEnvironment({
        ...validPrdEnv,
        KMS_OPENBAO_ADDR: 'http://openbao.security.svc.cluster.local:8200',
      }).KMS_OPENBAO_ADDR,
    ).toBe('http://openbao.security.svc.cluster.local:8200');

    for (const key of [
      'APP_NAME',
      'USER_SECRET',
      'USER_REFRESH_SECRET',
      'ADMIN_SECRET',
      'ADMIN_REFRESH_SECRET',
      'DATABASE_URL',
      'REDIS_URL',
      'BLIND_INDEX_KEY',
      'KMS_OPENBAO_KEY_NAME',
    ] as const) {
      const missingKey = { ...validPrdEnv };
      delete missingKey[key];
      expect(() => parseEnvironment(missingKey)).toThrow(new RegExp(key));
    }

    expect(() => parseEnvironment({ ...validPrdEnv, KMS_PROVIDER: KmsProvider.Local })).toThrow(
      /KMS_PROVIDER=local/,
    );
    expect(() => parseEnvironment({ ...validPrdEnv, KMS_LEGACY_PROVIDERS: 'gcp-typo' })).toThrow(
      /Unknown KMS provider/,
    );
    expect(() =>
      parseEnvironment({
        ...validPrdEnv,
        KMS_OPENBAO_ADDR: 'http://public-openbao.example.com:8200',
      }),
    ).toThrow(/https:\/\//);
  });
});
