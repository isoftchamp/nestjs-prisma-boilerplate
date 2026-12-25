import { createHmac, timingSafeEqual } from 'node:crypto';

import { type DataKeyWrapper } from '../encryption.types.js';

/**
 * Lazy-loads `@azure/keyvault-keys` + `@azure/identity` only when `KMS_PROVIDER=azure`.
 * Binds AAD cryptographically by storing `HMAC-SHA256(dek, aad) || wrappedDek`.
 */
export function createAzureKmsWrapper(keyId: string, timeoutMs: number): DataKeyWrapper {
  let clientPromise:
    | Promise<InstanceType<(typeof import('@azure/keyvault-keys'))['CryptographyClient']>>
    | undefined;

  const getClient = () => {
    clientPromise ??= Promise.all([import('@azure/keyvault-keys'), import('@azure/identity')]).then(
      ([{ CryptographyClient }, { DefaultAzureCredential }]) =>
        new CryptographyClient(keyId, new DefaultAzureCredential()),
    );
    return clientPromise;
  };

  return {
    name: `azure-kv:${keyId}`,

    async wrap(key: Buffer, aad: Buffer): Promise<Buffer> {
      const client = await getClient();
      const wrapped = await client.wrapKey('RSA-OAEP-256', key, {
        abortSignal: AbortSignal.timeout(timeoutMs),
      });
      const aadTag = createHmac('sha256', key).update(aad).digest();
      return Buffer.concat([aadTag, Buffer.from(wrapped.result)]);
    },

    async unwrap(wrappedKey: Buffer, aad: Buffer): Promise<Buffer> {
      if (wrappedKey.byteLength <= 32) {
        throw new Error('Invalid Azure Key Vault wrapped key envelope');
      }
      const expectedTag = wrappedKey.subarray(0, 32);
      const cipherKey = wrappedKey.subarray(32);

      const client = await getClient();
      const unwrapped = await client.unwrapKey('RSA-OAEP-256', cipherKey, {
        abortSignal: AbortSignal.timeout(timeoutMs),
      });
      const dek = Buffer.from(unwrapped.result);
      const computedTag = createHmac('sha256', dek).update(aad).digest();
      if (!timingSafeEqual(expectedTag, computedTag)) {
        throw new Error('Azure Key Vault AAD integrity check failed');
      }
      return dek;
    },
  };
}
