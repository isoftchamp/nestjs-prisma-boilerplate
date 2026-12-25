import { Injectable } from '@nestjs/common';

import { type EnvelopeKeyRewrapResult, type FieldEncryptionContext } from './encryption.types.js';
import {
  decryptEnvelope,
  encryptEnvelope,
  isEnvelopeCiphertext,
  parseEnvelope,
} from './envelope-encryption.js';
import { type EnvelopeKeyring } from './envelope-keyring.js';

@Injectable()
export class FieldEncryptionService {
  constructor(private readonly keyring: EnvelopeKeyring) {}

  get primaryWrappingKeyName(): string {
    return this.keyring.primaryWrappingKeyName;
  }

  isEncrypted(value: unknown): boolean {
    return isEnvelopeCiphertext(value);
  }

  async encrypt(plaintext: string, context: FieldEncryptionContext): Promise<string> {
    const scopeId = context.scopeId ?? `model:${context.model}`;
    const { id, key } = await this.keyring.activeKey(scopeId);
    return encryptEnvelope(plaintext, id, key, this.buildFieldAad(context, id));
  }

  async decrypt(ciphertext: string, context: FieldEncryptionContext): Promise<string> {
    const parsed = parseEnvelope(ciphertext);
    if (!parsed) {
      throw new Error(`Invalid encryption envelope on ${context.model}.${context.fieldPath}`);
    }

    const dek = await this.keyring.keyById(parsed.kid);
    if (!dek) {
      throw new Error(`Envelope data key ${parsed.kid} not found`);
    }

    return decryptEnvelope(parsed.ciphertext, dek.key, this.buildFieldAad(context, parsed.kid));
  }

  async rewrapAllKeys(options?: {
    batchSize?: number;
    forceSameWrapper?: boolean;
  }): Promise<EnvelopeKeyRewrapResult> {
    return this.keyring.rewrapKeys(options);
  }

  private buildFieldAad(context: FieldEncryptionContext, dekId: string): Buffer {
    return Buffer.from(`field:v1|${context.model}|${context.fieldPath}|${dekId}`, 'utf8');
  }
}
