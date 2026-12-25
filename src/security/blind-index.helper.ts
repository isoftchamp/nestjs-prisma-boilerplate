import { createHmac } from 'node:crypto';

import {
  type EncryptedNormalizer,
  type EncryptedPlainType,
  type SearchTokenSpec,
  type SearchTokenStrategy,
} from './encryption.types.js';

export function normalizeEncryptedFieldValue(
  value: unknown,
  normalize?: EncryptedNormalizer,
): string {
  const raw = typeof value === 'string' ? value : String(value ?? '');
  const trimmed = raw.trim();

  switch (normalize) {
    case 'email':
    case 'lowercase':
      return trimmed.toLowerCase();
    case 'phone': {
      const hasPlus = trimmed.startsWith('+');
      const digits = trimmed.replace(/\D/g, '');
      return hasPlus ? `+${digits}` : digits;
    }
    default:
      return trimmed;
  }
}

export function hashBlindIndex(
  value: unknown,
  options: {
    modelName: string;
    fieldPath: string;
    normalize?: EncryptedNormalizer;
  },
  blindIndexKey: string,
): string {
  const normalized = normalizeEncryptedFieldValue(value, options.normalize);
  return createHmac('sha256', blindIndexKey)
    .update(`blind:v1|${options.modelName}|${options.fieldPath}|${normalized}`)
    .digest('hex');
}

export function serializeEncryptedPlainValue(
  value: unknown,
  plainType: EncryptedPlainType,
): string {
  switch (plainType) {
    case 'string':
      return String(value);
    case 'number':
      return String(Number(value));
    case 'boolean':
      return value ? 'true' : 'false';
    case 'date':
      return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
    case 'json':
    case 'array':
      return JSON.stringify(value);
  }
}

export function deserializeEncryptedPlainValue(
  serialized: string,
  plainType: EncryptedPlainType,
): unknown {
  switch (plainType) {
    case 'string':
      return serialized;
    case 'number':
      return Number(serialized);
    case 'boolean':
      return serialized === 'true';
    case 'date':
      return new Date(serialized);
    case 'json':
    case 'array':
      return JSON.parse(serialized) as unknown;
  }
}

function generateTokensForStrategy(
  rawValue: string,
  strategy: SearchTokenStrategy,
  minPrefix: number,
  maxPrefix: number,
): string[] {
  const lowered = rawValue.trim().toLowerCase();
  if (!lowered) {
    return [];
  }

  switch (strategy) {
    case 'exact':
      return [lowered];
    case 'prefix': {
      const tokens: string[] = [];
      const limit = Math.min(lowered.length, maxPrefix);
      for (let len = minPrefix; len <= limit; len += 1) {
        tokens.push(lowered.slice(0, len));
      }
      return tokens;
    }
    case 'word':
      return lowered.split(/[^a-z0-9]+/).filter((word) => word.length >= minPrefix);
    case 'word-prefix': {
      const words = lowered.split(/[^a-z0-9]+/).filter((word) => word.length >= minPrefix);
      const tokens: string[] = [];
      for (const word of words) {
        const limit = Math.min(word.length, maxPrefix);
        for (let len = minPrefix; len <= limit; len += 1) {
          tokens.push(word.slice(0, len));
        }
      }
      return tokens;
    }
    case 'email-prefix': {
      const [localPart] = lowered.split('@');
      if (!localPart) {
        return [];
      }
      const tokens: string[] = [];
      const limit = Math.min(localPart.length, maxPrefix);
      for (let len = minPrefix; len <= limit; len += 1) {
        tokens.push(localPart.slice(0, len));
      }
      return tokens;
    }
    case 'email-domain': {
      const [, domain] = lowered.split('@');
      return domain ? [domain] : [];
    }
    case 'phone-last4': {
      const digits = lowered.replace(/\D/g, '');
      return digits.length >= 4 ? [digits.slice(-4)] : [];
    }
  }
}

export function buildSearchTokenHashes(
  specs: readonly SearchTokenSpec[],
  blindIndexKey: string,
): string[] {
  const hashes = new Set<string>();

  for (const spec of specs) {
    if (spec.value === null || spec.value === undefined) {
      continue;
    }
    const raw = typeof spec.value === 'string' ? spec.value : String(spec.value);
    const minPrefix = spec.minPrefixLength ?? 2;
    const maxPrefix = spec.maxPrefixLength ?? 16;

    for (const strategy of spec.strategies) {
      const tokens = generateTokensForStrategy(raw, strategy, minPrefix, maxPrefix);
      for (const token of tokens) {
        const digest = createHmac('sha256', blindIndexKey)
          .update(`search:v1|${spec.namespace}|${strategy}|${token}`)
          .digest('hex');
        hashes.add(digest);
      }
    }
  }

  return [...hashes].sort();
}
