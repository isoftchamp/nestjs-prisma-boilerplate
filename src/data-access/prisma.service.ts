import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

import { type Configuration, configuration } from '@/config/configuration.js';
import { EnvelopeKeyring } from '@/security/envelope-keyring.js';
import { FieldEncryptionService } from '@/security/field-encryption.service.js';
import { createKmsWrapperRegistry } from '@/security/kms/kms-wrapper.factory.js';

import { createPrismaEnvelopeKeyStore } from './prisma-envelope-key-store.js';
import { createPrismaFieldEncryptionExtension } from './prisma-field-encryption.extension.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  declare readonly fieldEncryption: FieldEncryptionService;

  constructor(@Inject(configuration.KEY) config: Configuration) {
    super();

    // Key store uses the unextended base delegate to avoid recursive extension invocation.
    const keyStore = createPrismaEnvelopeKeyStore(this.encryptionKey);
    const kmsRegistry = createKmsWrapperRegistry(config.kms);
    const keyring = new EnvelopeKeyring(
      keyStore,
      kmsRegistry.primary,
      kmsRegistry.wrappersByName,
      (identity) =>
        Buffer.from(`dek:v1|${identity.id}|${identity.scopeId}|${identity.version}`, 'utf8'),
      config.kms.dekCacheTtlSeconds * 1000,
    );
    const fieldEncryption = new FieldEncryptionService(keyring);

    const extendedClient = this.$extends(
      createPrismaFieldEncryptionExtension({
        fieldEncryption,
        blindIndexKey: config.kms.blindIndexKey,
      }),
    );

    Object.defineProperties(extendedClient, {
      fieldEncryption: {
        value: fieldEncryption,
        enumerable: true,
      },
      onModuleInit: {
        value: async () => {
          await this.$connect();
        },
      },
      onModuleDestroy: {
        value: async () => {
          await this.$disconnect();
        },
      },
    });

    return extendedClient as unknown as PrismaService;
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
