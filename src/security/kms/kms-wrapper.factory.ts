import { type Configuration } from '@/config/configuration.js';
import { KmsProvider } from '@/config/environment.js';

import { type DataKeyWrapper, type KmsWrapperRegistry } from '../encryption.types.js';
import { createAwsKmsWrapper } from './aws-kms.wrapper.js';
import { createAzureKmsWrapper } from './azure-kms.wrapper.js';
import { createGcpKmsWrapper } from './gcp-kms.wrapper.js';
import { createLocalDataKeyWrapper } from './local-kms.wrapper.js';
import { createOpenBaoKmsWrapper } from './openbao-kms.wrapper.js';

function createWrapperForProvider(
  provider: KmsProvider,
  kmsConfig: Configuration['kms'],
): DataKeyWrapper {
  switch (provider) {
    case KmsProvider.Local:
      return createLocalDataKeyWrapper(kmsConfig.localMasterKey, 'local:dev');

    case KmsProvider.OpenBao:
      if (!kmsConfig.openbao.addr || !kmsConfig.openbao.token) {
        throw new Error('OpenBao KMS requires KMS_OPENBAO_ADDR and KMS_OPENBAO_TOKEN.');
      }
      return createOpenBaoKmsWrapper({
        addr: kmsConfig.openbao.addr,
        token: kmsConfig.openbao.token,
        transitMount: kmsConfig.openbao.transitMount,
        keyName: kmsConfig.openbao.keyName,
        namespace: kmsConfig.openbao.namespace,
        timeoutMs: kmsConfig.timeoutMs,
      });

    case KmsProvider.Gcp:
      if (!kmsConfig.gcp.keyName) {
        throw new Error('GCP KMS requires KMS_GCP_KEY_NAME.');
      }
      return createGcpKmsWrapper(kmsConfig.gcp.keyName, kmsConfig.timeoutMs);

    case KmsProvider.Aws:
      if (!kmsConfig.aws.keyId) {
        throw new Error('AWS KMS requires KMS_AWS_KEY_ID.');
      }
      return createAwsKmsWrapper(kmsConfig.aws.keyId, kmsConfig.aws.region, kmsConfig.timeoutMs);

    case KmsProvider.Azure:
      if (!kmsConfig.azure.keyId) {
        throw new Error('Azure Key Vault KMS requires KMS_AZURE_KEY_ID.');
      }
      return createAzureKmsWrapper(kmsConfig.azure.keyId, kmsConfig.timeoutMs);
  }
}

export function createKmsWrapperRegistry(kmsConfig: Configuration['kms']): KmsWrapperRegistry {
  const primary = createWrapperForProvider(kmsConfig.provider, kmsConfig);
  const wrappersByName = new Map<string, DataKeyWrapper>([[primary.name, primary]]);

  for (const legacyProvider of kmsConfig.legacyProviders) {
    if (legacyProvider === kmsConfig.provider) {
      continue;
    }
    const wrapper = createWrapperForProvider(legacyProvider, kmsConfig);
    wrappersByName.set(wrapper.name, wrapper);
  }

  return { primary, wrappersByName };
}
