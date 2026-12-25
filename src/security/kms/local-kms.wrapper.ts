import { createHash } from 'node:crypto';

import { type DataKeyWrapper } from '../encryption.types.js';
import { openAes256Gcm, sealAes256Gcm } from '../envelope-encryption.js';

export function createLocalDataKeyWrapper(
  masterKeyHex: string,
  label = 'local:dev',
): DataKeyWrapper {
  const wrappingKey = createHash('sha256').update(`local-wrap:v1\0${masterKeyHex}`).digest();

  return {
    name: label,
    wrap: async (key, aad) => sealAes256Gcm(key, wrappingKey, aad),
    unwrap: async (wrappedKey, aad) => openAes256Gcm(wrappedKey, wrappingKey, aad),
  };
}
