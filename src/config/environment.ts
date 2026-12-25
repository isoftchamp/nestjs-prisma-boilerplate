import { z } from 'zod';

import { AUTH_MODE, AuthMode } from './auth-mode.js';

export enum AppEnvironment {
  Development = 'dev',
  Staging = 'stg',
  Production = 'prd',
  Test = 'test',
}

export enum CacheMode {
  Memory = 'memory',
  Redis = 'redis',
}

export enum RedisMode {
  Cluster = 'cluster',
  Single = 'single',
}

export enum LoggerType {
  Nest = 'nest',
  Winston = 'winston',
}

export enum KmsProvider {
  Local = 'local',
  OpenBao = 'openbao',
  Gcp = 'gcp',
  Aws = 'aws',
  Azure = 'azure',
}

export const DEV_DEFAULTS = {
  APP_NAME: 'nestjs-prisma-boilerplate',
  USER_SECRET: 'USER_SECRET',
  USER_REFRESH_SECRET: 'USER_REFRESH_SECRET',
  ADMIN_SECRET: 'ADMIN_SECRET',
  ADMIN_REFRESH_SECRET: 'ADMIN_REFRESH_SECRET',
  REDIS_URL: 'redis://127.0.0.1:6379',
  BLIND_INDEX_KEY: 'dev-blind-index-key-change-me-in-staging-and-prod',
} as const;

export const DEV_CONDITIONAL_DEFAULTS = {
  DATABASE_URL: 'mongodb://127.0.0.1:27017/nestjs-prisma-boilerplate',
  KMS_LOCAL_MASTER_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  KMS_OPENBAO_KEY_NAME: 'app-field-encryption',
  SESSION_COOKIE_NAME: 'app_session',
} as const;

const optionalHttpUrl = z
  .string()
  .optional()
  .transform((value) => (value && value.trim().length > 0 ? value.trim() : undefined))
  .pipe(
    z
      .string()
      .url()
      .refine((value) => {
        const protocol = new URL(value).protocol;
        return protocol === 'http:' || protocol === 'https:';
      }, 'Must use http:// or https://')
      .optional(),
  );

const ALLOWED_KMS_PROVIDERS = new Set<string>(Object.values(KmsProvider));

const environmentSchema = z
  .object({
    APP_NAME: z.string().min(1).default(DEV_DEFAULTS.APP_NAME),
    APP_ENV: z.enum(AppEnvironment).default(AppEnvironment.Development),
    APP_PORT: z.coerce.number().int().positive().default(5000),
    WORKER_PORT: z.coerce.number().int().positive().default(5001),
    ALLOWED_CORS: z.string().optional(),
    BODY_SIZE: z.string().min(1).default('10mb'),
    UPLOAD_FOLDER: z.string().min(1).default('upload'),

    USER_SECRET: z.string().min(1).default(DEV_DEFAULTS.USER_SECRET),
    USER_TOKEN_EXPIRE_IN: z.string().min(1).default('1d'),
    USER_REFRESH_SECRET: z.string().min(1).default(DEV_DEFAULTS.USER_REFRESH_SECRET),
    USER_REFRESH_TOKEN_EXPIRE_IN: z.string().min(1).default('7d'),
    ADMIN_SECRET: z.string().min(1).default(DEV_DEFAULTS.ADMIN_SECRET),
    ADMIN_TOKEN_EXPIRE_IN: z.string().min(1).default('15m'),
    ADMIN_REFRESH_SECRET: z.string().min(1).default(DEV_DEFAULTS.ADMIN_REFRESH_SECRET),
    ADMIN_REFRESH_TOKEN_EXPIRE_IN: z.string().min(1).default('7d'),

    SESSION_SECRET: z.string().optional(),
    SESSION_COOKIE_NAME: z.string().min(1).default(DEV_CONDITIONAL_DEFAULTS.SESSION_COOKIE_NAME),
    SESSION_IDLE_TTL_SECONDS: z.coerce.number().int().positive().default(604_800),
    SESSION_MAX_TTL_SECONDS: z.coerce.number().int().positive().default(2_592_000),
    SESSION_SLIDE_THRESHOLD_SECONDS: z.coerce.number().int().positive().default(3_600),
    APP_ORIGIN: z.string().optional(),

    DATABASE_URL: z.string().optional(),

    KMS_PROVIDER: z.enum(KmsProvider).default(KmsProvider.Local),
    KMS_LEGACY_PROVIDERS: z.string().optional(),
    KMS_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
    KMS_DEK_CACHE_TTL_SECONDS: z.coerce.number().int().nonnegative().default(300),
    KMS_LOCAL_MASTER_KEY: z
      .string()
      .optional()
      .transform((value) => (value && value.trim().length > 0 ? value.trim() : undefined))
      .pipe(
        z
          .string()
          .regex(/^[0-9a-fA-F]{64}$/, 'KMS_LOCAL_MASTER_KEY must be a 64-character hex string')
          .optional(),
      ),
    BLIND_INDEX_KEY: z.string().min(16).default(DEV_DEFAULTS.BLIND_INDEX_KEY),
    KMS_OPENBAO_ADDR: optionalHttpUrl,
    KMS_OPENBAO_TOKEN: z.string().optional(),
    KMS_OPENBAO_TRANSIT_MOUNT: z.string().min(1).default('transit'),
    KMS_OPENBAO_KEY_NAME: z.string().min(1).default(DEV_CONDITIONAL_DEFAULTS.KMS_OPENBAO_KEY_NAME),
    KMS_OPENBAO_NAMESPACE: z.string().optional(),
    KMS_GCP_KEY_NAME: z.string().optional(),
    KMS_AWS_KEY_ID: z.string().optional(),
    KMS_AWS_REGION: z.string().min(1).default('ap-southeast-1'),
    KMS_AZURE_KEY_ID: optionalHttpUrl,

    CACHE_MODE: z.enum(CacheMode).default(CacheMode.Redis),
    CACHE_TTL: z.coerce.number().int().nonnegative().default(3600000),

    REDIS_MODE: z.enum(RedisMode).default(RedisMode.Single),
    REDIS_URL: z.string().min(1).default(DEV_DEFAULTS.REDIS_URL),

    LOGGER_TYPE: z.enum(LoggerType).default(LoggerType.Winston),
    LOGGER_MAX_FILES: z.string().min(1).default('30d'),
    LOGGER_LEVEL: z.string().min(1).default('warn'),
    LOGGER_DATABASE_URL: z.string().optional(),
    LOGGER_POD_NAME: z.string().optional(),
    LOGGER_POD_NAMESPACE: z.string().optional(),
    LOGGER_NODE_NAME: z.string().optional(),

    SWAGGER_TITLE: z.string().min(1).default('Nest.js boilerplate'),
    SWAGGER_DESCRIPTION: z.string().min(1).default('Nest.js boilerplate'),
    SWAGGER_VERSION: z.string().min(1).default('1.0'),
    SWAGGER_FAVICON: z.string().min(1).default('/assets/favicon.ico'),
    SWAGGER_ENDPOINT: z.string().min(1).default('/api-docs'),
    SWAGGER_BASIC_AUTH_USER: z.string().optional(),
    SWAGGER_BASIC_AUTH_PASSWORD: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.SESSION_IDLE_TTL_SECONDS > env.SESSION_MAX_TTL_SECONDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_IDLE_TTL_SECONDS'],
        message: 'SESSION_IDLE_TTL_SECONDS must be less than or equal to SESSION_MAX_TTL_SECONDS',
      });
    }
    if (env.SESSION_SLIDE_THRESHOLD_SECONDS > env.SESSION_IDLE_TTL_SECONDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_SLIDE_THRESHOLD_SECONDS'],
        message:
          'SESSION_SLIDE_THRESHOLD_SECONDS must be less than or equal to SESSION_IDLE_TTL_SECONDS',
      });
    }

    const legacyProviders = (env.KMS_LEGACY_PROVIDERS ?? '')
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    for (const provider of legacyProviders) {
      if (!ALLOWED_KMS_PROVIDERS.has(provider)) {
        ctx.addIssue({
          code: 'custom',
          path: ['KMS_LEGACY_PROVIDERS'],
          message: `Unknown KMS provider "${provider}" in KMS_LEGACY_PROVIDERS`,
        });
      }
    }
    const activeKmsProviders = new Set<string>([env.KMS_PROVIDER, ...legacyProviders]);

    const isHostedEnv =
      env.APP_ENV === AppEnvironment.Staging || env.APP_ENV === AppEnvironment.Production;

    if (isHostedEnv) {
      for (const [key, devDefault] of Object.entries(DEV_DEFAULTS)) {
        if (env[key as keyof typeof DEV_DEFAULTS] === devDefault) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} must not use the development default in stg or prd`,
          });
        }
      }

      if (
        !env.DATABASE_URL?.trim() ||
        env.DATABASE_URL.trim() === DEV_CONDITIONAL_DEFAULTS.DATABASE_URL
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message: 'DATABASE_URL must be configured to a non-default value in stg or prd',
        });
      }

      if (activeKmsProviders.has(KmsProvider.Local)) {
        ctx.addIssue({
          code: 'custom',
          path: ['KMS_PROVIDER'],
          message:
            'KMS_PROVIDER=local is not allowed in staging/production; configure openbao, gcp, aws, or azure',
        });
      }

      if (env.KMS_LOCAL_MASTER_KEY === DEV_CONDITIONAL_DEFAULTS.KMS_LOCAL_MASTER_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['KMS_LOCAL_MASTER_KEY'],
          message: 'KMS_LOCAL_MASTER_KEY must not use the development default in stg or prd',
        });
      }

      if (activeKmsProviders.has(KmsProvider.OpenBao)) {
        if (env.KMS_OPENBAO_KEY_NAME === DEV_CONDITIONAL_DEFAULTS.KMS_OPENBAO_KEY_NAME) {
          ctx.addIssue({
            code: 'custom',
            path: ['KMS_OPENBAO_KEY_NAME'],
            message: 'KMS_OPENBAO_KEY_NAME must not use the development default in stg or prd',
          });
        }
        if (env.KMS_OPENBAO_ADDR) {
          const parsedAddr = new URL(env.KMS_OPENBAO_ADDR);
          const isPrivateClusterDns = parsedAddr.hostname.endsWith('.svc.cluster.local');
          if (parsedAddr.protocol !== 'https:' && !isPrivateClusterDns) {
            ctx.addIssue({
              code: 'custom',
              path: ['KMS_OPENBAO_ADDR'],
              message:
                'KMS_OPENBAO_ADDR must use https:// (or private *.svc.cluster.local) in stg or prd',
            });
          }
        }
      }

      if (AUTH_MODE === AuthMode.Cookie) {
        if (!env.SESSION_SECRET?.trim()) {
          ctx.addIssue({
            code: 'custom',
            path: ['SESSION_SECRET'],
            message: 'SESSION_SECRET is required when AUTH_MODE is cookie in staging/production',
          });
        }
        if (env.SESSION_COOKIE_NAME === DEV_CONDITIONAL_DEFAULTS.SESSION_COOKIE_NAME) {
          ctx.addIssue({
            code: 'custom',
            path: ['SESSION_COOKIE_NAME'],
            message: 'SESSION_COOKIE_NAME must not use the development default in stg or prd',
          });
        }
        if (env.APP_ORIGIN?.trim() && !env.APP_ORIGIN.trim().startsWith('https://')) {
          ctx.addIssue({
            code: 'custom',
            path: ['APP_ORIGIN'],
            message: 'APP_ORIGIN must use https:// in stg or prd',
          });
        }
      }
    }

    if (activeKmsProviders.has(KmsProvider.OpenBao)) {
      if (!env.KMS_OPENBAO_ADDR?.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: ['KMS_OPENBAO_ADDR'],
          message: 'KMS_OPENBAO_ADDR is required when OpenBao KMS is enabled',
        });
      }
      if (!env.KMS_OPENBAO_TOKEN?.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: ['KMS_OPENBAO_TOKEN'],
          message: 'KMS_OPENBAO_TOKEN is required when OpenBao KMS is enabled',
        });
      }
    }
    if (activeKmsProviders.has(KmsProvider.Gcp) && !env.KMS_GCP_KEY_NAME?.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['KMS_GCP_KEY_NAME'],
        message: 'KMS_GCP_KEY_NAME is required when GCP KMS is enabled',
      });
    }
    if (activeKmsProviders.has(KmsProvider.Aws) && !env.KMS_AWS_KEY_ID?.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['KMS_AWS_KEY_ID'],
        message: 'KMS_AWS_KEY_ID is required when AWS KMS is enabled',
      });
    }
    if (activeKmsProviders.has(KmsProvider.Azure) && !env.KMS_AZURE_KEY_ID?.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['KMS_AZURE_KEY_ID'],
        message: 'KMS_AZURE_KEY_ID is required when Azure Key Vault KMS is enabled',
      });
    }
  });

export type Environment = z.infer<typeof environmentSchema>;

export const parseEnvironment = (
  rawEnv: Record<string, string | undefined> = process.env,
): Environment => environmentSchema.parse(rawEnv);
