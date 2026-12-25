import {
  AppEnvironment,
  DEV_CONDITIONAL_DEFAULTS,
  DEV_DEFAULTS,
  type Environment,
  KmsProvider,
} from './environment.js';

const parseLegacyProviders = (raw: string | undefined): KmsProvider[] =>
  raw
    ?.split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item): item is KmsProvider =>
      Object.values(KmsProvider).includes(item as KmsProvider),
    ) ?? [];

export const createKmsConfig = (environment: Environment) => {
  const isLocal =
    environment.APP_ENV === AppEnvironment.Development ||
    environment.APP_ENV === AppEnvironment.Test;

  if (!isLocal) {
    if (environment.KMS_PROVIDER === KmsProvider.Local) {
      throw new Error(
        'KMS_PROVIDER=local is not allowed in staging/production; configure openbao, gcp, aws, or azure',
      );
    }
    if (environment.BLIND_INDEX_KEY === DEV_DEFAULTS.BLIND_INDEX_KEY) {
      throw new Error('BLIND_INDEX_KEY must be set to a non-default value in staging/production');
    }
  }

  return {
    provider: environment.KMS_PROVIDER,
    legacyProviders: parseLegacyProviders(environment.KMS_LEGACY_PROVIDERS),
    timeoutMs: environment.KMS_TIMEOUT_MS,
    dekCacheTtlSeconds: environment.KMS_DEK_CACHE_TTL_SECONDS,
    localMasterKey:
      environment.KMS_LOCAL_MASTER_KEY ??
      (isLocal ? DEV_CONDITIONAL_DEFAULTS.KMS_LOCAL_MASTER_KEY : ''),
    blindIndexKey: environment.BLIND_INDEX_KEY,
    openbao: {
      addr: environment.KMS_OPENBAO_ADDR?.trim() || undefined,
      token: environment.KMS_OPENBAO_TOKEN?.trim() || undefined,
      transitMount: environment.KMS_OPENBAO_TRANSIT_MOUNT,
      keyName: environment.KMS_OPENBAO_KEY_NAME,
      namespace: environment.KMS_OPENBAO_NAMESPACE?.trim() || undefined,
    },
    gcp: {
      keyName: environment.KMS_GCP_KEY_NAME?.trim() || undefined,
    },
    aws: {
      keyId: environment.KMS_AWS_KEY_ID?.trim() || undefined,
      region: environment.KMS_AWS_REGION,
    },
    azure: {
      keyId: environment.KMS_AZURE_KEY_ID?.trim() || undefined,
    },
  };
};
