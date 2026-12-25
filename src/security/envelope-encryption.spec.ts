import { describe, expect, it, vi } from 'vitest';

import { type EnvelopeKeyStore, type WrappedEnvelopeKey } from './encryption.types.js';
import { isEnvelopeCiphertext } from './envelope-encryption.js';
import { EnvelopeKeyring } from './envelope-keyring.js';
import { FieldEncryptionService } from './field-encryption.service.js';
import { createLocalDataKeyWrapper } from './kms/local-kms.wrapper.js';

function createInMemoryKeyStore(): EnvelopeKeyStore {
  const rows = new Map<string, WrappedEnvelopeKey>();

  return {
    async findLatest(scopeId) {
      const matching = [...rows.values()]
        .filter((row) => row.scopeId === scopeId)
        .sort((a, b) => b.version - a.version);
      return matching[0] ?? null;
    },
    async findById(id) {
      return rows.get(id) ?? null;
    },
    async insertIfAbsent(key) {
      const conflict = [...rows.values()].some(
        (row) => row.scopeId === key.scopeId && row.version === key.version,
      );
      if (conflict) {
        return false;
      }
      rows.set(key.id, { ...key, wrappedKey: Uint8Array.from(key.wrappedKey) });
      return true;
    },
    async list({ cursor, take }) {
      const sorted = [...rows.values()].sort((a, b) => a.id.localeCompare(b.id));
      const startIndex = cursor ? sorted.findIndex((row) => row.id === cursor) + 1 : 0;
      return sorted.slice(startIndex, startIndex + take);
    },
    async replaceWrappedKey(input) {
      const current = rows.get(input.id);
      if (
        !current ||
        current.wrappingKeyName !== input.expectedWrappingKeyName ||
        !Buffer.from(current.wrappedKey).equals(Buffer.from(input.expectedWrappedKey))
      ) {
        return false;
      }
      rows.set(input.id, {
        ...current,
        wrappedKey: Uint8Array.from(input.wrappedKey),
        wrappingKeyName: input.wrappingKeyName,
      });
      return true;
    },
  };
}

describe('Envelope encryption & keyring', () => {
  const aadFor = (id: { id: string; scopeId: string; version: number }) =>
    Buffer.from(`dek:v1|${id.id}|${id.scopeId}|${id.version}`, 'utf8');

  it('encrypts and decrypts with field-bound AAD and rejects cross-field tampering', async () => {
    const store = createInMemoryKeyStore();
    const wrapper = createLocalDataKeyWrapper('a'.repeat(64), 'local:v1');
    const keyring = new EnvelopeKeyring(
      store,
      wrapper,
      new Map([[wrapper.name, wrapper]]),
      aadFor,
      60_000,
    );
    const service = new FieldEncryptionService(keyring);

    const ciphertext = await service.encrypt('alice@example.com', {
      model: 'User',
      fieldPath: 'email',
    });

    expect(isEnvelopeCiphertext(ciphertext)).toBe(true);
    expect(ciphertext).not.toContain('alice');
    expect(await service.decrypt(ciphertext, { model: 'User', fieldPath: 'email' })).toBe(
      'alice@example.com',
    );

    // Cross-field swap fails AAD verification
    await expect(
      service.decrypt(ciphertext, { model: 'User', fieldPath: 'phone' }),
    ).rejects.toThrow();
  });

  it('supports zero-downtime KEK rewrapping across KMS providers without re-encrypting data', async () => {
    const store = createInMemoryKeyStore();
    const oldWrapper = createLocalDataKeyWrapper('1'.repeat(64), 'local:old');
    const newWrapper = createLocalDataKeyWrapper('2'.repeat(64), 'local:new');

    const oldKeyring = new EnvelopeKeyring(
      store,
      oldWrapper,
      new Map([[oldWrapper.name, oldWrapper]]),
      aadFor,
      60_000,
    );
    const oldService = new FieldEncryptionService(oldKeyring);
    const ciphertext = await oldService.encrypt('secret-value', {
      model: 'User',
      fieldPath: 'email',
    });

    const migratingKeyring = new EnvelopeKeyring(
      store,
      newWrapper,
      new Map([
        [newWrapper.name, newWrapper],
        [oldWrapper.name, oldWrapper],
      ]),
      aadFor,
      60_000,
    );
    const rewrapResult = await migratingKeyring.rewrapKeys();
    expect(rewrapResult).toEqual({ rewrapped: 1, skipped: 0, conflicts: 0 });

    // After rewrap completes, old wrapper can be retired while existing ciphertext still decrypts
    const postMigrationKeyring = new EnvelopeKeyring(
      store,
      newWrapper,
      new Map([[newWrapper.name, newWrapper]]),
      aadFor,
      60_000,
    );
    const postService = new FieldEncryptionService(postMigrationKeyring);
    expect(await postService.decrypt(ciphertext, { model: 'User', fieldPath: 'email' })).toBe(
      'secret-value',
    );
  });

  it('bounds the in-memory DEK cache to maxCacheEntries', async () => {
    const store = createInMemoryKeyStore();
    const wrapper = createLocalDataKeyWrapper('c'.repeat(64), 'local:v1');
    const keyring = new EnvelopeKeyring(
      store,
      wrapper,
      new Map([[wrapper.name, wrapper]]),
      aadFor,
      60_000,
      2,
    );

    const k1 = await keyring.activeKey('scope:1');
    const k2 = await keyring.activeKey('scope:2');
    const k3 = await keyring.activeKey('scope:3');

    expect((await keyring.keyById(k1.id))?.key).toEqual(k1.key);
    expect((await keyring.keyById(k2.id))?.key).toEqual(k2.key);
    expect((await keyring.keyById(k3.id))?.key).toEqual(k3.key);
  });

  it('serves cached DEKs without repeated store or KMS queries and deduplicates concurrent lookups', async () => {
    const store = createInMemoryKeyStore();
    const findLatestSpy = vi.spyOn(store, 'findLatest');
    const findByIdSpy = vi.spyOn(store, 'findById');
    const wrapper = createLocalDataKeyWrapper('d'.repeat(64), 'local:v1');
    const unwrapSpy = vi.spyOn(wrapper, 'unwrap');

    const keyring = new EnvelopeKeyring(
      store,
      wrapper,
      new Map([[wrapper.name, wrapper]]),
      aadFor,
      60_000,
    );
    const service = new FieldEncryptionService(keyring);

    // Concurrent activeKey writes share one provisioning/lookup
    const [ct1, ct2, ct3] = await Promise.all([
      service.encrypt('a@example.com', { model: 'User', fieldPath: 'email' }),
      service.encrypt('b@example.com', { model: 'User', fieldPath: 'email' }),
      service.encrypt('c@example.com', { model: 'User', fieldPath: 'email' }),
    ]);
    expect(findLatestSpy).toHaveBeenCalledTimes(1);

    // Cached decrypts make 0 store/KMS calls
    expect(await service.decrypt(ct1, { model: 'User', fieldPath: 'email' })).toBe('a@example.com');
    expect(await service.decrypt(ct2, { model: 'User', fieldPath: 'email' })).toBe('b@example.com');
    expect(findByIdSpy).toHaveBeenCalledTimes(0);
    expect(unwrapSpy).toHaveBeenCalledTimes(0);

    // After clearing cache, concurrent decrypts deduplicate to 1 store read + 1 KMS unwrap
    keyring.clearCache();
    const decrypted = await Promise.all([
      service.decrypt(ct1, { model: 'User', fieldPath: 'email' }),
      service.decrypt(ct2, { model: 'User', fieldPath: 'email' }),
      service.decrypt(ct3, { model: 'User', fieldPath: 'email' }),
    ]);
    expect(decrypted).toEqual(['a@example.com', 'b@example.com', 'c@example.com']);
    expect(findByIdSpy).toHaveBeenCalledTimes(1);
    expect(unwrapSpy).toHaveBeenCalledTimes(1);
  });
});
