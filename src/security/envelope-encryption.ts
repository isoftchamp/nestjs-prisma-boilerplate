import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ENVELOPE_PREFIX = 'enc:v1.';
const CIPHER_ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export function sealAes256Gcm(plaintext: Buffer, key: Buffer, aad: Buffer): Buffer {
  if (key.byteLength !== 32) {
    throw new Error('AES-256-GCM key must be 32 bytes.');
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER_ALGO, key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]);
}

export function openAes256Gcm(payload: Buffer, key: Buffer, aad: Buffer): Buffer {
  if (key.byteLength !== 32) {
    throw new Error('AES-256-GCM key must be 32 bytes.');
  }
  if (payload.byteLength < IV_BYTES + TAG_BYTES) {
    throw new Error('Invalid encrypted payload');
  }
  const iv = payload.subarray(0, IV_BYTES);
  const tag = payload.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = payload.subarray(IV_BYTES + TAG_BYTES);

  const decipher = createDecipheriv(CIPHER_ALGO, key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function encryptEnvelope(value: string, kid: string, key: Buffer, aad: Buffer): string {
  const sealed = sealAes256Gcm(Buffer.from(value, 'utf8'), key, aad);
  return `${ENVELOPE_PREFIX}${kid}.${sealed.toString('base64url')}`;
}

export function parseEnvelope(value: string): { kid: string; ciphertext: Buffer } | undefined {
  if (!value.startsWith(ENVELOPE_PREFIX)) {
    return undefined;
  }

  const match = /^([a-f0-9-]{36})\.([A-Za-z0-9_-]+)$/.exec(value.slice(ENVELOPE_PREFIX.length));
  if (!match) {
    throw new Error('Invalid encrypted envelope format');
  }

  return {
    kid: match[1],
    ciphertext: Buffer.from(match[2], 'base64url'),
  };
}

export function isEnvelopeCiphertext(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  try {
    return parseEnvelope(value) !== undefined;
  } catch {
    return false;
  }
}

export function decryptEnvelope(ciphertext: Buffer, key: Buffer, aad: Buffer): string {
  return openAes256Gcm(ciphertext, key, aad).toString('utf8');
}
