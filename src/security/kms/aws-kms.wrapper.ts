import { type DataKeyWrapper } from '../encryption.types.js';

/**
 * Lazy-loads `@aws-sdk/client-kms` only when `KMS_PROVIDER=aws` (or legacy fallback).
 */
export function createAwsKmsWrapper(
  keyId: string,
  region: string,
  timeoutMs: number,
): DataKeyWrapper {
  let sdkPromise:
    | Promise<{
        mod: typeof import('@aws-sdk/client-kms');
        client: InstanceType<(typeof import('@aws-sdk/client-kms'))['KMSClient']>;
      }>
    | undefined;

  const getSdk = () => {
    sdkPromise ??= import('@aws-sdk/client-kms').then((mod) => ({
      mod,
      client: new mod.KMSClient({ region }),
    }));
    return sdkPromise;
  };

  return {
    name: `aws-kms:${keyId}`,

    async wrap(key: Buffer, aad: Buffer): Promise<Buffer> {
      const { mod, client } = await getSdk();
      const res = await client.send(
        new mod.EncryptCommand({
          KeyId: keyId,
          Plaintext: key,
          EncryptionContext: { aad: aad.toString('base64') },
        }),
        { abortSignal: AbortSignal.timeout(timeoutMs) },
      );

      if (!res.CiphertextBlob) {
        throw new Error('AWS KMS could not wrap data key');
      }

      return Buffer.from(res.CiphertextBlob);
    },

    async unwrap(wrappedKey: Buffer, aad: Buffer): Promise<Buffer> {
      const { mod, client } = await getSdk();
      const res = await client.send(
        new mod.DecryptCommand({
          KeyId: keyId,
          CiphertextBlob: wrappedKey,
          EncryptionContext: { aad: aad.toString('base64') },
        }),
        { abortSignal: AbortSignal.timeout(timeoutMs) },
      );

      if (!res.Plaintext) {
        throw new Error('AWS KMS could not unwrap data key');
      }

      return Buffer.from(res.Plaintext);
    },
  };
}
