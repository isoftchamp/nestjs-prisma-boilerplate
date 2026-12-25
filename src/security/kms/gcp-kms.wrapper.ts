import { type DataKeyWrapper } from '../encryption.types.js';

/**
 * Lazy-loads `@google-cloud/kms` only when `KMS_PROVIDER=gcp` (or legacy fallback).
 */
export function createGcpKmsWrapper(keyName: string, timeoutMs: number): DataKeyWrapper {
  let clientPromise:
    | Promise<InstanceType<(typeof import('@google-cloud/kms'))['KeyManagementServiceClient']>>
    | undefined;

  const getClient = () => {
    clientPromise ??= import('@google-cloud/kms').then(
      ({ KeyManagementServiceClient }) => new KeyManagementServiceClient(),
    );
    return clientPromise;
  };

  return {
    name: `gcp-kms:${keyName}`,

    async wrap(key: Buffer, aad: Buffer): Promise<Buffer> {
      const client = await getClient();
      const [res] = await client.encrypt(
        {
          name: keyName,
          plaintext: key,
          additionalAuthenticatedData: aad,
        },
        { timeout: timeoutMs },
      );

      if (!res.ciphertext) {
        throw new Error('GCP Cloud KMS could not wrap data key');
      }

      return Buffer.isBuffer(res.ciphertext) ? res.ciphertext : Buffer.from(res.ciphertext);
    },

    async unwrap(wrappedKey: Buffer, aad: Buffer): Promise<Buffer> {
      const client = await getClient();
      const [res] = await client.decrypt(
        {
          name: keyName,
          ciphertext: wrappedKey,
          additionalAuthenticatedData: aad,
        },
        { timeout: timeoutMs },
      );

      if (!res.plaintext) {
        throw new Error('GCP Cloud KMS could not unwrap data key');
      }

      return Buffer.isBuffer(res.plaintext) ? res.plaintext : Buffer.from(res.plaintext);
    },
  };
}
