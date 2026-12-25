export interface DataKeyWrapper {
  readonly name: string;
  wrap(key: Buffer, aad: Buffer): Promise<Buffer>;
  unwrap(wrappedKey: Buffer, aad: Buffer): Promise<Buffer>;
}

export interface EnvelopeKeyIdentity {
  id: string;
  scopeId: string;
  version: number;
}

export interface WrappedEnvelopeKey extends EnvelopeKeyIdentity {
  wrappedKey: Uint8Array;
  wrappingKeyName: string;
}

export interface EnvelopeDataKey {
  id: string;
  key: Buffer;
  version: number;
}

export interface EnvelopeKeyRewrapResult {
  rewrapped: number;
  skipped: number;
  conflicts: number;
}

export interface EnvelopeKeyStore {
  findLatest(scopeId: string): Promise<WrappedEnvelopeKey | null>;
  findById(id: string): Promise<WrappedEnvelopeKey | null>;
  insertIfAbsent(key: WrappedEnvelopeKey): Promise<boolean>;
  list(input: { cursor?: string; take: number }): Promise<WrappedEnvelopeKey[]>;
  replaceWrappedKey(input: {
    id: string;
    expectedWrappedKey: Uint8Array;
    expectedWrappingKeyName: string;
    wrappedKey: Uint8Array;
    wrappingKeyName: string;
  }): Promise<boolean>;
}

export interface FieldEncryptionContext {
  model: string;
  fieldPath: string;
  scopeId?: string;
}

export interface KmsWrapperRegistry {
  primary: DataKeyWrapper;
  wrappersByName: ReadonlyMap<string, DataKeyWrapper>;
}

export interface OpenBaoKmsOptions {
  addr: string;
  token: string;
  transitMount: string;
  keyName: string;
  namespace?: string;
  timeoutMs: number;
}

export type EncryptedPlainType = 'string' | 'number' | 'boolean' | 'date' | 'json' | 'array';
export type EncryptedNormalizer = 'email' | 'phone' | 'lowercase';
export type SearchTokenStrategy =
  'exact' | 'prefix' | 'word' | 'word-prefix' | 'email-prefix' | 'email-domain' | 'phone-last4';

export interface SearchTokenSpec {
  namespace: string;
  value: unknown;
  strategies: readonly SearchTokenStrategy[];
  minPrefixLength?: number;
  maxPrefixLength?: number;
}

export interface EncryptedFieldConfig {
  sourceField: string;
  fieldPath: string;
  encryptedField?: string;
  plainType: EncryptedPlainType;
  nullable?: true;
  hashField?: string;
  hashFieldNullable?: true;
  normalize?: EncryptedNormalizer;
  searchTokenTargetField?: string;
  searchTokenNamespace?: string;
  searchTokenStrategies?: readonly SearchTokenStrategy[];
  searchTokenMinPrefixLength?: number;
  searchTokenMaxPrefixLength?: number;
}

export interface EncryptedFieldRegistry {
  readonly models: Readonly<Record<string, readonly EncryptedFieldConfig[]>>;
  readonly modelRelations: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly modelScopes: Readonly<Record<string, string>>;
}
