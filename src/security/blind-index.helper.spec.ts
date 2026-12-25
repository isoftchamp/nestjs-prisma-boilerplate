import { describe, expect, it } from 'vitest';

import {
  buildSearchTokenHashes,
  deserializeEncryptedPlainValue,
  hashBlindIndex,
  normalizeEncryptedFieldValue,
  serializeEncryptedPlainValue,
} from './blind-index.helper.js';

describe('blind-index helpers', () => {
  it('normalizes email, phone, and lowercase values consistently', () => {
    expect(normalizeEncryptedFieldValue('  Alice@Example.COM ', 'email')).toBe('alice@example.com');
    expect(normalizeEncryptedFieldValue(' +1 (555) 123-4567 ', 'phone')).toBe('+15551234567');
    expect(normalizeEncryptedFieldValue(' Hello ', 'lowercase')).toBe('hello');
  });

  it('produces domain-separated deterministic blind index hashes', () => {
    const h1 = hashBlindIndex(
      'Alice@Example.com',
      { modelName: 'User', fieldPath: 'email', normalize: 'email' },
      'key-1',
    );
    const h2 = hashBlindIndex(
      ' alice@example.com ',
      { modelName: 'User', fieldPath: 'email', normalize: 'email' },
      'key-1',
    );
    const otherField = hashBlindIndex(
      'alice@example.com',
      { modelName: 'User', fieldPath: 'backupEmail', normalize: 'email' },
      'key-1',
    );

    expect(h1).toBe(h2);
    expect(h1).not.toBe(otherField);
  });

  it('round-trips supported plain types and generates search token hashes', () => {
    const now = new Date('2026-12-25T00:00:00.000Z');
    expect(
      deserializeEncryptedPlainValue(serializeEncryptedPlainValue(42, 'number'), 'number'),
    ).toBe(42);
    expect(
      deserializeEncryptedPlainValue(serializeEncryptedPlainValue(true, 'boolean'), 'boolean'),
    ).toBe(true);
    expect(
      deserializeEncryptedPlainValue(serializeEncryptedPlainValue(now, 'date'), 'date'),
    ).toEqual(now);
    expect(
      deserializeEncryptedPlainValue(serializeEncryptedPlainValue({ a: 1 }, 'json'), 'json'),
    ).toEqual({ a: 1 });

    const tokens = buildSearchTokenHashes(
      [
        {
          namespace: 'user.email',
          value: 'Alice@Example.com',
          strategies: ['email-prefix', 'email-domain'],
        },
      ],
      'key-1',
    );
    expect(tokens.length).toBeGreaterThanOrEqual(4);
  });
});
