import { Prisma } from '@prisma/client';

import { encryptedFieldRegistry } from '@/generated/prisma/encrypted-fields.registry.js';
import {
  buildSearchTokenHashes,
  deserializeEncryptedPlainValue,
  hashBlindIndex,
  serializeEncryptedPlainValue,
} from '@/security/blind-index.helper.js';
import {
  type EncryptedFieldConfig,
  type EncryptedFieldRegistry,
  type SearchTokenSpec,
} from '@/security/encryption.types.js';
import { isEnvelopeCiphertext } from '@/security/envelope-encryption.js';
import { type FieldEncryptionService } from '@/security/field-encryption.service.js';

type MutableRecord = Record<string, unknown>;

const WRITE_OPERATIONS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
]);
const CREATE_OPERATIONS = new Set(['create', 'createMany', 'createManyAndReturn']);
const LOGICAL_WHERE_KEYS = new Set(['AND', 'OR', 'NOT']);
const RELATION_FILTER_KEYS = new Set(['is', 'isNot', 'some', 'every', 'none']);

function isPlainRecord(value: unknown): value is MutableRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !Buffer.isBuffer(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function clonePrismaValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(clonePrismaValue);
  }
  if (value instanceof Date) {
    return new Date(value);
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.from(value);
  }
  if (!isPlainRecord(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, nested]) => nested !== undefined)
      .map(([key, nested]) => [key, clonePrismaValue(nested)]),
  );
}

function getPlaceholder(config: EncryptedFieldConfig): unknown {
  if (config.nullable) {
    return config.plainType === 'json' ? Prisma.DbNull : null;
  }

  switch (config.plainType) {
    case 'string':
      return '';
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'date':
      return new Date(0);
    case 'array':
      return [];
    case 'json':
      return Prisma.JsonNull;
  }
}

function shouldEncrypt(value: unknown, config: EncryptedFieldConfig): boolean {
  if (value === undefined || value === null || isEnvelopeCiphertext(value)) {
    return false;
  }
  if (config.plainType === 'string' && value === '') {
    return false;
  }
  if (config.plainType === 'array' && Array.isArray(value) && value.length === 0) {
    return false;
  }
  return true;
}

function getWriteFieldTarget(data: MutableRecord, field: string) {
  if (!(field in data)) {
    return undefined;
  }
  const value = data[field];
  if (isPlainRecord(value) && 'set' in value) {
    return { container: value, key: 'set', value: value.set, setEnvelope: true };
  }
  return { container: data, key: field, value, setEnvelope: false };
}

function setWriteField(
  data: MutableRecord,
  field: string,
  value: unknown,
  setEnvelope = false,
): void {
  data[field] = setEnvelope ? { set: value } : value;
}

function getPathValue(target: unknown, parts: string[]): unknown {
  let current: unknown = target;
  for (const part of parts) {
    if (!isPlainRecord(current) || !(part in current)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function hasWritePath(data: MutableRecord, fieldPath: string): boolean {
  const [root, ...rest] = fieldPath.split('.');
  const target = getWriteFieldTarget(data, root);
  if (!target) {
    return false;
  }
  if (rest.length === 0) {
    return true;
  }
  return getPathValue(target.value, rest) !== undefined;
}

async function transformPathValueAsync(
  target: unknown,
  parts: string[],
  transform: (value: unknown) => Promise<unknown>,
): Promise<void> {
  if (Array.isArray(target)) {
    for (const item of target) {
      await transformPathValueAsync(item, parts, transform);
    }
    return;
  }
  if (!isPlainRecord(target)) {
    return;
  }

  const [part, ...remaining] = parts;
  if (!part || !(part in target)) {
    return;
  }

  if (remaining.length === 0) {
    target[part] = await transform(target[part]);
    return;
  }

  await transformPathValueAsync(target[part], remaining, transform);
}

function resolveScopeId(
  modelName: string,
  data: MutableRecord,
  registry: EncryptedFieldRegistry,
): string {
  const scopeField = registry.modelScopes[modelName];
  if (scopeField) {
    const scopeTarget = getWriteFieldTarget(data, scopeField);
    if (scopeTarget && typeof scopeTarget.value === 'string' && scopeTarget.value.length > 0) {
      return `${scopeField}:${scopeTarget.value}`;
    }
  }
  return `model:${modelName}`;
}

function setSearchTokenHashes(
  modelName: string,
  data: MutableRecord,
  operation: string,
  fields: readonly EncryptedFieldConfig[],
  blindIndexKey: string,
): void {
  const fieldsByTarget = new Map<string, EncryptedFieldConfig[]>();
  for (const field of fields) {
    if (
      field.searchTokenTargetField &&
      field.searchTokenNamespace &&
      field.searchTokenStrategies?.length
    ) {
      const list = fieldsByTarget.get(field.searchTokenTargetField) ?? [];
      list.push(field);
      fieldsByTarget.set(field.searchTokenTargetField, list);
    }
  }

  for (const [targetField, sourceFields] of fieldsByTarget) {
    const changed = sourceFields.filter((f) => hasWritePath(data, f.fieldPath));
    if (changed.length === 0 && !CREATE_OPERATIONS.has(operation)) {
      continue;
    }
    if (targetField in data && changed.length !== sourceFields.length) {
      continue;
    }
    if (!CREATE_OPERATIONS.has(operation) && changed.length !== sourceFields.length) {
      throw new Error(
        `${modelName}.${targetField} requires all encrypted search-token source fields on partial updates`,
      );
    }

    const specs: SearchTokenSpec[] = sourceFields.map((field) => {
      const [root, ...rest] = field.fieldPath.split('.');
      const target = getWriteFieldTarget(data, root);
      const val = target
        ? rest.length > 0
          ? getPathValue(target.value, rest)
          : target.value
        : undefined;
      return {
        namespace: field.searchTokenNamespace!,
        value: val,
        strategies: field.searchTokenStrategies!,
        minPrefixLength: field.searchTokenMinPrefixLength,
        maxPrefixLength: field.searchTokenMaxPrefixLength,
      };
    });

    data[targetField] = buildSearchTokenHashes(specs, blindIndexKey);
  }
}

async function encryptWriteData(
  modelName: string,
  data: unknown,
  operation: string,
  fieldEncryption: FieldEncryptionService,
  blindIndexKey: string,
  registry: EncryptedFieldRegistry,
): Promise<void> {
  if (Array.isArray(data)) {
    for (const item of data) {
      await encryptWriteData(modelName, item, operation, fieldEncryption, blindIndexKey, registry);
    }
    return;
  }
  if (!isPlainRecord(data)) {
    return;
  }

  const fields = registry.models[modelName] ?? [];
  const scopeId = resolveScopeId(modelName, data, registry);
  setSearchTokenHashes(modelName, data, operation, fields, blindIndexKey);

  for (const config of fields) {
    const [sourceField, ...nestedPath] = config.fieldPath.split('.');
    const sourceTarget = getWriteFieldTarget(data, sourceField);
    if (!sourceTarget) {
      continue;
    }

    if (nestedPath.length > 0) {
      await transformPathValueAsync(sourceTarget.value, nestedPath, async (value) => {
        if (!shouldEncrypt(value, config)) {
          return value;
        }
        if (config.hashField) {
          setWriteField(
            data,
            config.hashField,
            hashBlindIndex(
              value,
              { modelName, fieldPath: config.fieldPath, normalize: config.normalize },
              blindIndexKey,
            ),
          );
        }
        const serialized = serializeEncryptedPlainValue(value, config.plainType);
        return fieldEncryption.encrypt(serialized, {
          model: modelName,
          fieldPath: config.fieldPath,
          scopeId,
        });
      });
      continue;
    }

    if (!config.encryptedField) {
      throw new Error(`${modelName}.${sourceField} has no paired encryptedField`);
    }

    const value = sourceTarget.value;
    const isJson = config.plainType === 'json';
    const isJsonNull =
      isJson &&
      (value === null ||
        value === Prisma.DbNull ||
        value === Prisma.JsonNull ||
        value instanceof Prisma.NullTypes.DbNull ||
        value instanceof Prisma.NullTypes.JsonNull);

    if (isJsonNull || !shouldEncrypt(value, config)) {
      if (isJsonNull && value === null) {
        sourceTarget.container[sourceTarget.key] = Prisma.DbNull;
      }
      if (!isEnvelopeCiphertext(value)) {
        setWriteField(data, config.encryptedField, null, sourceTarget.setEnvelope);
        if (config.hashField) {
          setWriteField(data, config.hashField, null);
        }
      }
      continue;
    }

    const serialized = serializeEncryptedPlainValue(value, config.plainType);
    const ciphertext = await fieldEncryption.encrypt(serialized, {
      model: modelName,
      fieldPath: config.fieldPath,
      scopeId,
    });

    setWriteField(data, config.encryptedField, ciphertext, sourceTarget.setEnvelope);
    sourceTarget.container[sourceTarget.key] = getPlaceholder(config);

    if (config.hashField) {
      const hash = hashBlindIndex(
        value,
        { modelName, fieldPath: config.fieldPath, normalize: config.normalize },
        blindIndexKey,
      );
      setWriteField(data, config.hashField, hash);
    }
  }

  const relations = registry.modelRelations[modelName] ?? {};
  for (const [relationField, relatedModel] of Object.entries(relations)) {
    const relValue = data[relationField];
    if (!isPlainRecord(relValue)) {
      continue;
    }

    for (const opKey of ['create', 'update']) {
      if (opKey in relValue) {
        await encryptWriteData(
          relatedModel,
          relValue[opKey],
          opKey,
          fieldEncryption,
          blindIndexKey,
          registry,
        );
      }
    }

    if (isPlainRecord(relValue.createMany) && 'data' in relValue.createMany) {
      await encryptWriteData(
        relatedModel,
        relValue.createMany.data,
        'createMany',
        fieldEncryption,
        blindIndexKey,
        registry,
      );
    }

    if ('upsert' in relValue) {
      const upserts = Array.isArray(relValue.upsert) ? relValue.upsert : [relValue.upsert];
      for (const item of upserts) {
        if (isPlainRecord(item)) {
          if ('create' in item) {
            await encryptWriteData(
              relatedModel,
              item.create,
              'create',
              fieldEncryption,
              blindIndexKey,
              registry,
            );
          }
          if ('update' in item) {
            await encryptWriteData(
              relatedModel,
              item.update,
              'update',
              fieldEncryption,
              blindIndexKey,
              registry,
            );
          }
        }
      }
    }
  }
}

function appendWhereAnd(where: MutableRecord, clause: MutableRecord): void {
  if (!('AND' in where)) {
    where.AND = [clause];
  } else if (Array.isArray(where.AND)) {
    where.AND.push(clause);
  } else {
    where.AND = [where.AND, clause];
  }
}

function hashIfNonNull(
  value: unknown,
  modelName: string,
  config: EncryptedFieldConfig,
  blindIndexKey: string,
): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return hashBlindIndex(
    value,
    { modelName, fieldPath: config.fieldPath, normalize: config.normalize },
    blindIndexKey,
  );
}

function buildEncryptedWhereClauses(
  modelName: string,
  hashField: string,
  value: unknown,
  config: EncryptedFieldConfig,
  blindIndexKey: string,
): MutableRecord[] {
  if (value === undefined) {
    return [];
  }

  if (!isPlainRecord(value)) {
    return [{ [hashField]: hashIfNonNull(value, modelName, config, blindIndexKey) }];
  }

  const clauses: MutableRecord[] = [];
  for (const [op, operand] of Object.entries(value)) {
    if (operand === undefined) {
      continue;
    }

    switch (op) {
      case 'equals':
        clauses.push({
          [hashField]: { equals: hashIfNonNull(operand, modelName, config, blindIndexKey) },
        });
        break;
      case 'in':
        if (Array.isArray(operand)) {
          clauses.push({
            [hashField]: {
              in: operand
                .map((item) => hashIfNonNull(item, modelName, config, blindIndexKey))
                .filter((item): item is string => item !== null),
            },
          });
        }
        break;
      case 'notIn':
        if (Array.isArray(operand)) {
          clauses.push({
            [hashField]: {
              notIn: operand
                .map((item) => hashIfNonNull(item, modelName, config, blindIndexKey))
                .filter((item): item is string => item !== null),
            },
          });
        }
        break;
      case 'not':
        clauses.push({
          [hashField]: { not: hashIfNonNull(operand, modelName, config, blindIndexKey) },
        });
        break;
      default:
        throw new Error(
          `Unsupported Prisma where operator "${op}" on encrypted field ${modelName}.${config.sourceField}; use equals, in, notIn, not, or searchTokenHashes.`,
        );
    }
  }

  return clauses;
}

function rewriteEncryptedWhere(
  modelName: string,
  where: unknown,
  blindIndexKey: string,
  registry: EncryptedFieldRegistry,
): void {
  if (!isPlainRecord(where)) {
    return;
  }

  const relations = registry.modelRelations[modelName] ?? {};

  for (const [key, value] of Object.entries(where)) {
    if (LOGICAL_WHERE_KEYS.has(key)) {
      if (Array.isArray(value)) {
        value.forEach((entry) => rewriteEncryptedWhere(modelName, entry, blindIndexKey, registry));
      } else {
        rewriteEncryptedWhere(modelName, value, blindIndexKey, registry);
      }
      continue;
    }

    if (key in relations && isPlainRecord(value)) {
      const relatedModel = relations[key];
      let matchedFilterKey = false;
      for (const filterKey of RELATION_FILTER_KEYS) {
        if (filterKey in value) {
          matchedFilterKey = true;
          rewriteEncryptedWhere(relatedModel, value[filterKey], blindIndexKey, registry);
        }
      }
      if (!matchedFilterKey) {
        rewriteEncryptedWhere(relatedModel, value, blindIndexKey, registry);
      }
      continue;
    }

    const config = (registry.models[modelName] ?? []).find(
      (field) =>
        field.sourceField === key && field.fieldPath === field.sourceField && field.hashField,
    );
    if (!config?.hashField) {
      continue;
    }

    const clauses = buildEncryptedWhereClauses(
      modelName,
      config.hashField,
      value,
      config,
      blindIndexKey,
    );
    if (clauses.length === 0) {
      continue;
    }

    delete where[key];
    for (const clause of clauses) {
      const hasCollision = Object.keys(clause).some((k) => k in where);
      if (clauses.length === 1 && !hasCollision) {
        Object.assign(where, clause);
      } else {
        appendWhereAnd(where, clause);
      }
    }
  }
}

function ensureEncryptedSelects(
  modelName: string,
  args: MutableRecord,
  registry: EncryptedFieldRegistry,
): void {
  if (isPlainRecord(args.select)) {
    for (const config of registry.models[modelName] ?? []) {
      if (
        config.encryptedField &&
        config.sourceField in args.select &&
        args.select[config.sourceField] !== false
      ) {
        args.select[config.encryptedField] = true;
      }
    }
  }

  for (const containerName of ['select', 'include'] as const) {
    const container = args[containerName];
    if (!isPlainRecord(container)) {
      continue;
    }
    const relations = registry.modelRelations[modelName] ?? {};
    for (const [relationField, relatedModel] of Object.entries(relations)) {
      const relArgs = container[relationField];
      if (isPlainRecord(relArgs)) {
        ensureEncryptedSelects(relatedModel, relArgs, registry);
      }
    }
  }
}

async function decryptEncryptedPrismaResult(
  modelName: string,
  result: unknown,
  fieldEncryption: FieldEncryptionService,
  registry: EncryptedFieldRegistry,
): Promise<unknown> {
  if (Array.isArray(result)) {
    for (const item of result) {
      await decryptEncryptedPrismaResult(modelName, item, fieldEncryption, registry);
    }
    return result;
  }
  if (!isPlainRecord(result)) {
    return result;
  }

  for (const config of registry.models[modelName] ?? []) {
    if (config.fieldPath === config.sourceField) {
      if (config.encryptedField && config.encryptedField in result) {
        const encryptedValue = result[config.encryptedField];
        if (typeof encryptedValue === 'string' && isEnvelopeCiphertext(encryptedValue)) {
          const decryptedRaw = await fieldEncryption.decrypt(encryptedValue, {
            model: modelName,
            fieldPath: config.fieldPath,
          });
          result[config.sourceField] = deserializeEncryptedPlainValue(
            decryptedRaw,
            config.plainType,
          );
        }
        delete result[config.encryptedField];
      }
      continue;
    }

    const [, ...nestedPath] = config.fieldPath.split('.');
    await transformPathValueAsync(result[config.sourceField], nestedPath, async (value) => {
      if (typeof value === 'string' && isEnvelopeCiphertext(value)) {
        const decryptedRaw = await fieldEncryption.decrypt(value, {
          model: modelName,
          fieldPath: config.fieldPath,
        });
        return deserializeEncryptedPlainValue(decryptedRaw, config.plainType);
      }
      return value;
    });
  }

  const relations = registry.modelRelations[modelName] ?? {};
  for (const [relationField, relatedModel] of Object.entries(relations)) {
    if (
      relationField in result &&
      result[relationField] !== null &&
      result[relationField] !== undefined
    ) {
      await decryptEncryptedPrismaResult(
        relatedModel,
        result[relationField],
        fieldEncryption,
        registry,
      );
    }
  }

  return result;
}

export function createPrismaFieldEncryptionExtension(options: {
  fieldEncryption: FieldEncryptionService;
  blindIndexKey: string;
  registry?: EncryptedFieldRegistry;
}) {
  const registry = options.registry ?? encryptedFieldRegistry;

  return Prisma.defineExtension({
    name: 'prisma-field-encryption',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const cloned = clonePrismaValue(args);
          if (isPlainRecord(cloned)) {
            ensureEncryptedSelects(model, cloned, registry);

            if ('where' in cloned) {
              rewriteEncryptedWhere(model, cloned.where, options.blindIndexKey, registry);
            }

            if (WRITE_OPERATIONS.has(operation)) {
              if ('data' in cloned) {
                await encryptWriteData(
                  model,
                  cloned.data,
                  operation,
                  options.fieldEncryption,
                  options.blindIndexKey,
                  registry,
                );
              }
              if (operation === 'upsert') {
                if ('create' in cloned) {
                  await encryptWriteData(
                    model,
                    cloned.create,
                    'create',
                    options.fieldEncryption,
                    options.blindIndexKey,
                    registry,
                  );
                }
                if ('update' in cloned) {
                  await encryptWriteData(
                    model,
                    cloned.update,
                    'update',
                    options.fieldEncryption,
                    options.blindIndexKey,
                    registry,
                  );
                }
              }
            }
          }

          const result = await query((cloned ?? args) as typeof args);
          return decryptEncryptedPrismaResult(model, result, options.fieldEncryption, registry);
        },
      },
    },
  });
}
