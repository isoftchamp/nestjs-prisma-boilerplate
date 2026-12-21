import crypto from 'node:crypto';
import { promisify } from 'node:util';

const argon2Async = promisify(crypto.argon2);

const ARGON2ID_MEMORY_KIB = 65_536;
const ARGON2ID_PASSES = 3;
const ARGON2ID_PARALLELISM = 1;
const ARGON2ID_TAG_LENGTH = 32;
const ARGON2ID_SALT_LENGTH = 16;

const PHC_PATTERN =
  /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

export async function hashPassword(password: string): Promise<string> {
  const nonce = crypto.randomBytes(ARGON2ID_SALT_LENGTH);
  const derived = await argon2Async('argon2id', {
    message: password,
    nonce,
    parallelism: ARGON2ID_PARALLELISM,
    tagLength: ARGON2ID_TAG_LENGTH,
    memory: ARGON2ID_MEMORY_KIB,
    passes: ARGON2ID_PASSES,
  });

  const saltB64 = nonce.toString('base64').replace(/=+$/g, '');
  const hashB64 = derived.toString('base64').replace(/=+$/g, '');
  return `$argon2id$v=19$m=${ARGON2ID_MEMORY_KIB},t=${ARGON2ID_PASSES},p=${ARGON2ID_PARALLELISM}$${saltB64}$${hashB64}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const match = storedHash.match(PHC_PATTERN);
  if (!match) {
    return false;
  }

  const memory = Number.parseInt(match[1], 10);
  const passes = Number.parseInt(match[2], 10);
  const parallelism = Number.parseInt(match[3], 10);
  const nonce = decodeUnpaddedBase64(match[4]);
  const expected = decodeUnpaddedBase64(match[5]);

  if (
    !Number.isFinite(memory) ||
    !Number.isFinite(passes) ||
    !Number.isFinite(parallelism) ||
    memory < 8 ||
    passes < 1 ||
    parallelism < 1 ||
    nonce.length < 8 ||
    expected.length < 16
  ) {
    return false;
  }

  const actual = await argon2Async('argon2id', {
    message: password,
    nonce,
    parallelism,
    tagLength: expected.length,
    memory,
    passes,
  });

  if (actual.length !== expected.length) {
    return false;
  }

  return crypto.timingSafeEqual(actual, expected);
}

function decodeUnpaddedBase64(value: string): Buffer {
  const remainder = value.length % 4;
  const padded = remainder === 0 ? value : `${value}${'='.repeat(4 - remainder)}`;
  return Buffer.from(padded, 'base64');
}
