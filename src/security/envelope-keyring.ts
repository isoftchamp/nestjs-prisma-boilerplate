import { randomBytes, randomUUID } from 'node:crypto';

import {
  type DataKeyWrapper,
  type EnvelopeDataKey,
  type EnvelopeKeyIdentity,
  type EnvelopeKeyRewrapResult,
  type EnvelopeKeyStore,
  type WrappedEnvelopeKey,
} from './encryption.types.js';

const DEFAULT_MAX_CACHE_ENTRIES = 10_000;

type CachedKeyEntry = {
  dataKey: EnvelopeDataKey;
  expiresAtMs: number;
};

export class EnvelopeKeyring {
  private readonly cache = new Map<string, CachedKeyEntry>();
  private readonly activeByScope = new Map<string, CachedKeyEntry>();
  private readonly inFlightById = new Map<string, Promise<EnvelopeDataKey | null>>();
  private readonly inFlightByScope = new Map<string, Promise<EnvelopeDataKey>>();

  constructor(
    private readonly store: EnvelopeKeyStore,
    private readonly primaryWrapper: DataKeyWrapper,
    private readonly wrappersByName: ReadonlyMap<string, DataKeyWrapper>,
    private readonly wrappingAad: (identity: EnvelopeKeyIdentity) => Buffer,
    private readonly cacheTtlMs: number,
    private readonly maxCacheEntries = DEFAULT_MAX_CACHE_ENTRIES,
  ) {}

  get primaryWrappingKeyName(): string {
    return this.primaryWrapper.name;
  }

  async activeKey(scopeId: string): Promise<EnvelopeDataKey> {
    const cached = this.readCacheEntry(this.activeByScope, scopeId);
    if (cached) {
      return cached;
    }

    let pending = this.inFlightByScope.get(scopeId);
    if (!pending) {
      pending = (async () => {
        const existing = await this.store.findLatest(scopeId);
        const dataKey = existing
          ? {
              id: existing.id,
              key: await this.unwrap(existing),
              version: existing.version,
            }
          : await this.createKey(scopeId, 1);

        this.writeCacheEntry(this.cache, dataKey.id, dataKey);
        this.writeCacheEntry(this.activeByScope, scopeId, dataKey);
        return dataKey;
      })().finally(() => {
        if (this.inFlightByScope.get(scopeId) === pending) {
          this.inFlightByScope.delete(scopeId);
        }
      });
      this.inFlightByScope.set(scopeId, pending);
    }

    return pending;
  }

  async keyById(id: string): Promise<EnvelopeDataKey | null> {
    const cached = this.readCacheEntry(this.cache, id);
    if (cached) {
      return cached;
    }

    let pending = this.inFlightById.get(id);
    if (!pending) {
      pending = (async () => {
        const existing = await this.store.findById(id);
        if (!existing) {
          return null;
        }

        const dataKey: EnvelopeDataKey = {
          id: existing.id,
          key: await this.unwrap(existing),
          version: existing.version,
        };
        this.writeCacheEntry(this.cache, dataKey.id, dataKey);
        return dataKey;
      })().finally(() => {
        if (this.inFlightById.get(id) === pending) {
          this.inFlightById.delete(id);
        }
      });
      this.inFlightById.set(id, pending);
    }

    return pending;
  }

  async rotateKey(scopeId: string): Promise<EnvelopeDataKey> {
    const existing = await this.store.findLatest(scopeId);
    const rotated = await this.createKey(scopeId, (existing?.version ?? 0) + 1);
    this.writeCacheEntry(this.cache, rotated.id, rotated);
    this.writeCacheEntry(this.activeByScope, scopeId, rotated);
    return rotated;
  }

  async rewrapKeys(
    options: {
      batchSize?: number;
      forceSameWrapper?: boolean;
    } = {},
  ): Promise<EnvelopeKeyRewrapResult> {
    const batchSize = options.batchSize ?? 100;
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1_000) {
      throw new Error('Key rewrap batch size must be between 1 and 1000');
    }

    const result: EnvelopeKeyRewrapResult = { rewrapped: 0, skipped: 0, conflicts: 0 };
    let cursor: string | undefined;

    while (true) {
      const rows = await this.store.list({ cursor, take: batchSize });
      if (rows.length === 0) {
        return result;
      }

      for (const row of rows) {
        if (!options.forceSameWrapper && row.wrappingKeyName === this.primaryWrapper.name) {
          result.skipped += 1;
          continue;
        }

        const dek = await this.unwrap(row);
        const rewrappedBytes = await this.primaryWrapper.wrap(dek, this.wrappingAad(row));
        const replaced = await this.store.replaceWrappedKey({
          id: row.id,
          expectedWrappedKey: row.wrappedKey,
          expectedWrappingKeyName: row.wrappingKeyName,
          wrappedKey: rewrappedBytes,
          wrappingKeyName: this.primaryWrapper.name,
        });

        if (replaced) {
          result.rewrapped += 1;
        } else {
          result.conflicts += 1;
        }
      }

      cursor = rows.at(-1)?.id;
    }
  }

  clearCache(): void {
    this.cache.clear();
    this.activeByScope.clear();
  }

  private async createKey(scopeId: string, version: number): Promise<EnvelopeDataKey> {
    const identity: EnvelopeKeyIdentity = { id: randomUUID(), scopeId, version };
    const key = randomBytes(32);
    const wrappedKey = await this.primaryWrapper.wrap(key, this.wrappingAad(identity));

    const inserted = await this.store.insertIfAbsent({
      ...identity,
      wrappedKey,
      wrappingKeyName: this.primaryWrapper.name,
    });

    if (inserted) {
      const dataKey: EnvelopeDataKey = { id: identity.id, key, version };
      this.writeCacheEntry(this.cache, identity.id, dataKey);
      return dataKey;
    }

    const raced = await this.store.findLatest(scopeId);
    if (!raced) {
      throw new Error(`Failed to provision envelope data key for scope ${scopeId}`);
    }
    return {
      id: raced.id,
      key: await this.unwrap(raced),
      version: raced.version,
    };
  }

  private async unwrap(row: WrappedEnvelopeKey): Promise<Buffer> {
    const cached = this.readCacheEntry(this.cache, row.id);
    if (cached) {
      return cached.key;
    }

    const wrapper = this.wrappersByName.get(row.wrappingKeyName);
    if (!wrapper) {
      throw new Error(
        `No KMS wrapper registered for wrappingKeyName "${row.wrappingKeyName}". ` +
          'Include its provider in KMS_LEGACY_PROVIDERS until rewrapKeys() completes.',
      );
    }

    const dek = await wrapper.unwrap(Buffer.from(row.wrappedKey), this.wrappingAad(row));
    if (dek.byteLength !== 32) {
      throw new Error(`Unwrapped DEK ${row.id} has invalid length (${dek.byteLength} bytes)`);
    }

    this.writeCacheEntry(this.cache, row.id, { id: row.id, key: dek, version: row.version });
    return dek;
  }

  private readCacheEntry(
    map: Map<string, CachedKeyEntry>,
    cacheKey: string,
  ): EnvelopeDataKey | null {
    if (this.cacheTtlMs <= 0) {
      return null;
    }
    const entry = map.get(cacheKey);
    if (!entry) {
      return null;
    }
    if (entry.expiresAtMs <= Date.now()) {
      map.delete(cacheKey);
      return null;
    }
    return entry.dataKey;
  }

  private writeCacheEntry(
    map: Map<string, CachedKeyEntry>,
    cacheKey: string,
    dataKey: EnvelopeDataKey,
  ): void {
    if (this.cacheTtlMs <= 0 || this.maxCacheEntries <= 0) {
      return;
    }
    if (map.size >= this.maxCacheEntries && !map.has(cacheKey)) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }
    map.set(cacheKey, { dataKey, expiresAtMs: Date.now() + this.cacheTtlMs });
  }
}
