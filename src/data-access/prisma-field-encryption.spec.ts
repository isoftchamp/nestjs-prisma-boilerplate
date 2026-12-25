import { describe, expect, it, vi } from 'vitest';

import { hashBlindIndex } from '@/security/blind-index.helper.js';
import { type EnvelopeKeyStore, type WrappedEnvelopeKey } from '@/security/encryption.types.js';
import { isEnvelopeCiphertext } from '@/security/envelope-encryption.js';
import { EnvelopeKeyring } from '@/security/envelope-keyring.js';
import { FieldEncryptionService } from '@/security/field-encryption.service.js';
import { createLocalDataKeyWrapper } from '@/security/kms/local-kms.wrapper.js';

import { parsePrismaEncryptedSchemaFiles } from '../../scripts/generate-prisma-encrypted-fields.js';
import { createPrismaFieldEncryptionExtension } from './prisma-field-encryption.extension.js';

function createTestFieldEncryption() {
  const rows = new Map<string, WrappedEnvelopeKey>();
  const store: EnvelopeKeyStore = {
    async findLatest(scopeId) {
      return [...rows.values()].find((r) => r.scopeId === scopeId) ?? null;
    },
    async findById(id) {
      return rows.get(id) ?? null;
    },
    async insertIfAbsent(key) {
      rows.set(key.id, key);
      return true;
    },
    async list() {
      return [...rows.values()];
    },
    async replaceWrappedKey() {
      return false;
    },
  };
  const wrapper = createLocalDataKeyWrapper('f'.repeat(64), 'local:test');
  const keyring = new EnvelopeKeyring(
    store,
    wrapper,
    new Map([[wrapper.name, wrapper]]),
    (id) => Buffer.from(`dek:v1|${id.id}|${id.scopeId}|${id.version}`, 'utf8'),
    60_000,
  );
  return new FieldEncryptionService(keyring);
}

describe('Prisma field encryption generator & extension', () => {
  it('parses @encrypted markers and rejects orphaned *Encrypted columns', () => {
    const registry = parsePrismaEncryptedSchemaFiles([
      {
        path: 'prisma/models/user.prisma',
        content: `
model User {
  id String @id
  /// @encrypted({"encryptedField":"emailEncrypted","plainType":"string","hashField":"emailHash","normalize":"email"})
  email String
  emailEncrypted String?
  emailHash String? @unique
}
`,
      },
    ]);

    expect(registry.models.User).toHaveLength(1);
    expect(registry.models.User[0]).toMatchObject({
      sourceField: 'email',
      encryptedField: 'emailEncrypted',
      hashField: 'emailHash',
      normalize: 'email',
    });

    expect(() =>
      parsePrismaEncryptedSchemaFiles([
        {
          path: 'prisma/models/bad.prisma',
          content: `
model Bad {
  id String @id
  secretEncrypted String?
}
`,
        },
      ]),
    ).toThrow(/no paired/);
  });

  it('encrypts writes, rewrites where clauses to blind index, injects select, and decrypts reads', async () => {
    const fieldEncryption = createTestFieldEncryption();
    const blindIndexKey = 'test-blind-index-key';
    const registry = parsePrismaEncryptedSchemaFiles([
      {
        path: 'prisma/models/user.prisma',
        content: `
model User {
  id String @id
  /// @encrypted({"encryptedField":"emailEncrypted","plainType":"string","hashField":"emailHash","normalize":"email"})
  email String
  emailEncrypted String?
  emailHash String? @unique
}
`,
      },
    ]);

    const extensionFn = createPrismaFieldEncryptionExtension({
      fieldEncryption,
      blindIndexKey,
      registry,
    }) as unknown as (client: { $extends: (def: unknown) => unknown }) => {
      query: {
        $allModels: {
          $allOperations: (ctx: {
            model: string;
            operation: string;
            args: Record<string, unknown>;
            query: (args: Record<string, unknown>) => Promise<unknown>;
          }) => Promise<unknown>;
        };
      };
    };

    const extension =
      typeof extensionFn === 'function'
        ? extensionFn({ $extends: (def) => def })
        : (extensionFn as ReturnType<typeof extensionFn>);
    const handler = extension.query.$allModels.$allOperations;

    // 1. Create write encrypts email -> emailEncrypted + emailHash + placeholder ''
    let persistedRow: Record<string, unknown> = {};
    const createResult = (await handler({
      model: 'User',
      operation: 'create',
      args: { data: { id: 'u1', email: 'Alice@Example.com' } },
      query: async (args) => {
        persistedRow = { ...(args.data as Record<string, unknown>) };
        return { ...persistedRow };
      },
    })) as Record<string, unknown>;

    expect(persistedRow.email).toBe('');
    expect(isEnvelopeCiphertext(persistedRow.emailEncrypted)).toBe(true);
    expect(persistedRow.emailHash).toBe(
      hashBlindIndex(
        'Alice@Example.com',
        { modelName: 'User', fieldPath: 'email', normalize: 'email' },
        blindIndexKey,
      ),
    );
    expect(createResult.email).toBe('Alice@Example.com');
    expect(createResult).not.toHaveProperty('emailEncrypted');

    // 2. findFirst rewrites where.email -> where.emailHash and auto-injects emailEncrypted in select
    const querySpy = vi.fn(async (_args: Record<string, unknown>) => ({ ...persistedRow }));
    const found = (await handler({
      model: 'User',
      operation: 'findFirst',
      args: { where: { email: 'alice@example.com' }, select: { id: true, email: true } },
      query: querySpy,
    })) as Record<string, unknown>;

    const rewrittenArgs = querySpy.mock.calls[0][0] as {
      where: Record<string, unknown>;
      select: Record<string, unknown>;
    };
    expect(rewrittenArgs.where).toEqual({ emailHash: persistedRow.emailHash });
    expect(rewrittenArgs.select).toEqual({ id: true, email: true, emailEncrypted: true });
    expect(found.email).toBe('Alice@Example.com');
    expect(found).not.toHaveProperty('emailEncrypted');

    // 3. Unsupported where operator throws
    await expect(
      handler({
        model: 'User',
        operation: 'findMany',
        args: { where: { email: { contains: 'alice' } } },
        query: vi.fn(),
      }),
    ).rejects.toThrow(/Unsupported Prisma where operator "contains"/);
  });
});
