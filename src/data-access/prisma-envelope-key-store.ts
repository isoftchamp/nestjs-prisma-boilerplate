import { Prisma, type PrismaClient } from '@prisma/client';

import { type EnvelopeKeyStore, type WrappedEnvelopeKey } from '@/security/encryption.types.js';

export function createPrismaEnvelopeKeyStore(
  delegate: PrismaClient['encryptionKey'],
): EnvelopeKeyStore {
  return {
    async findLatest(scopeId: string): Promise<WrappedEnvelopeKey | null> {
      return delegate.findFirst({
        where: { scopeId },
        orderBy: { version: 'desc' },
      });
    },

    async findById(id: string): Promise<WrappedEnvelopeKey | null> {
      return delegate.findUnique({ where: { id } });
    },

    async insertIfAbsent(key: WrappedEnvelopeKey): Promise<boolean> {
      try {
        await delegate.create({
          data: {
            id: key.id,
            scopeId: key.scopeId,
            version: key.version,
            wrappedKey: Buffer.from(key.wrappedKey),
            wrappingKeyName: key.wrappingKeyName,
          },
        });
        return true;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          return false;
        }
        throw error;
      }
    },

    async list({ cursor, take }): Promise<WrappedEnvelopeKey[]> {
      return delegate.findMany({
        orderBy: { id: 'asc' },
        take,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
    },

    async replaceWrappedKey(input): Promise<boolean> {
      const updated = await delegate.updateMany({
        where: {
          id: input.id,
          wrappedKey: Buffer.from(input.expectedWrappedKey),
          wrappingKeyName: input.expectedWrappingKeyName,
        },
        data: {
          wrappedKey: Buffer.from(input.wrappedKey),
          wrappingKeyName: input.wrappingKeyName,
        },
      });
      return updated.count === 1;
    },
  };
}
