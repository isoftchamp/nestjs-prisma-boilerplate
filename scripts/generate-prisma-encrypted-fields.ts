import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface EncryptedFieldMarker {
  encryptedField?: string;
  fieldPath?: string;
  plainType: 'string' | 'number' | 'boolean' | 'date' | 'json' | 'array';
  hashField?: string;
  normalize?: 'email' | 'phone' | 'lowercase';
  searchTokenTargetField?: string;
  searchTokenNamespace?: string;
  searchTokenStrategies?: Array<
    'exact' | 'prefix' | 'word' | 'word-prefix' | 'email-prefix' | 'email-domain' | 'phone-last4'
  >;
  searchTokenMinPrefixLength?: number;
  searchTokenMaxPrefixLength?: number;
}

export interface GeneratedEncryptedFieldConfig extends EncryptedFieldMarker {
  sourceField: string;
  fieldPath: string;
  nullable?: true;
  hashFieldNullable?: true;
}

export interface GeneratedEncryptedRegistry {
  models: Record<string, GeneratedEncryptedFieldConfig[]>;
  modelRelations: Record<string, Record<string, string>>;
  modelScopes: Record<string, string>;
}

const MARKER_PATTERN = /^\s*\/\/\/\s*@encrypted\((.+)\)\s*$/;
const SCOPE_MARKER_PATTERN = /^\s*\/\/\/\s*@encryptionScope\s*$/;
const MODEL_START_PATTERN = /^\s*model\s+([A-Za-z][A-Za-z0-9_]*)\s*\{/;
const FIELD_PATTERN = /^\s*([A-Za-z][A-Za-z0-9_]*)\s+([A-Za-z][A-Za-z0-9_]*)(\?|\[\])?(?=\s|$)/;

const ALLOWED_PLAIN_TYPES = new Set(['string', 'number', 'boolean', 'date', 'json', 'array']);
const ALLOWED_NORMALIZERS = new Set(['email', 'phone', 'lowercase']);
const ALLOWED_TOKEN_STRATEGIES = new Set([
  'exact',
  'prefix',
  'word',
  'word-prefix',
  'email-prefix',
  'email-domain',
  'phone-last4',
]);

function parseMarker(raw: string, location: string): EncryptedFieldMarker {
  let marker: EncryptedFieldMarker;
  try {
    marker = JSON.parse(raw) as EncryptedFieldMarker;
  } catch (error) {
    throw new Error(`${location}: invalid @encrypted JSON marker: ${String(error)}`, {
      cause: error,
    });
  }

  if (!ALLOWED_PLAIN_TYPES.has(marker.plainType)) {
    throw new Error(`${location}: unsupported plainType "${marker.plainType}"`);
  }
  if (marker.normalize && !ALLOWED_NORMALIZERS.has(marker.normalize)) {
    throw new Error(`${location}: unsupported normalizer "${marker.normalize}"`);
  }
  if (marker.searchTokenStrategies?.some((value) => !ALLOWED_TOKEN_STRATEGIES.has(value))) {
    throw new Error(`${location}: unsupported searchTokenStrategies value`);
  }

  return marker;
}

export function parsePrismaEncryptedSchemaFiles(
  files: ReadonlyArray<{ path: string; content: string }>,
): GeneratedEncryptedRegistry {
  const models: Record<string, GeneratedEncryptedFieldConfig[]> = {};
  const modelScopes: Record<string, string> = {};
  const allModelFields = new Map<
    string,
    Map<string, { typeName: string; isList: boolean; isNullable: boolean }>
  >();

  for (const file of files) {
    let currentModel: string | undefined;
    let currentFields:
      Map<string, { typeName: string; isList: boolean; isNullable: boolean }> | undefined;
    let pendingMarkers: Array<{ marker: EncryptedFieldMarker; location: string }> = [];
    let pendingScopeLocation: string | undefined;

    for (const [index, line] of file.content.split(/\r?\n/).entries()) {
      const location = `${file.path}:${index + 1}`;
      const modelMatch = line.match(MODEL_START_PATTERN);
      if (modelMatch) {
        currentModel = modelMatch[1];
        currentFields = new Map();
        allModelFields.set(currentModel, currentFields);
        pendingMarkers = [];
        pendingScopeLocation = undefined;
        continue;
      }

      if (!currentModel || !currentFields) {
        continue;
      }

      if (/^\s*}\s*$/.test(line)) {
        if (pendingMarkers.length > 0) {
          throw new Error(`${pendingMarkers[0].location}: @encrypted marker has no target field`);
        }
        if (pendingScopeLocation) {
          throw new Error(`${pendingScopeLocation}: @encryptionScope marker has no target field`);
        }
        validateModelDefinitions(currentModel, models[currentModel] ?? [], currentFields);
        currentModel = undefined;
        currentFields = undefined;
        continue;
      }

      const markerMatch = line.match(MARKER_PATTERN);
      if (markerMatch) {
        pendingMarkers.push({ marker: parseMarker(markerMatch[1], location), location });
        continue;
      }

      if (SCOPE_MARKER_PATTERN.test(line)) {
        if (pendingScopeLocation) {
          throw new Error(`${location}: duplicate @encryptionScope marker on same field`);
        }
        pendingScopeLocation = location;
        continue;
      }

      if (/^\s*\/\/\//.test(line)) {
        continue;
      }

      const fieldMatch = line.match(FIELD_PATTERN);
      if (!fieldMatch) {
        continue;
      }

      const fieldName = fieldMatch[1];
      const typeName = fieldMatch[2];
      const modifier = fieldMatch[3];
      const isNullable = modifier === '?';
      const isList = modifier === '[]';
      currentFields.set(fieldName, { typeName, isList, isNullable });

      if (pendingScopeLocation) {
        if (typeName !== 'String' || isList) {
          throw new Error(
            `${pendingScopeLocation}: @encryptionScope requires a scalar String field`,
          );
        }
        if (modelScopes[currentModel]) {
          throw new Error(
            `${pendingScopeLocation}: model ${currentModel} already defines @encryptionScope`,
          );
        }
        modelScopes[currentModel] = fieldName;
        pendingScopeLocation = undefined;
      }

      if (pendingMarkers.length > 0) {
        for (const { marker } of pendingMarkers) {
          const fieldPath = marker.fieldPath ?? fieldName;
          const config: GeneratedEncryptedFieldConfig = {
            ...marker,
            sourceField: fieldName,
            fieldPath,
            ...(isNullable ? { nullable: true as const } : {}),
          };
          (models[currentModel] ??= []).push(config);
        }
        pendingMarkers = [];
      }
    }
  }

  const modelNames = new Set(allModelFields.keys());
  const modelRelations: Record<string, Record<string, string>> = {};
  for (const [modelName, fields] of allModelFields.entries()) {
    const relations: Record<string, string> = {};
    for (const [fieldName, meta] of fields.entries()) {
      if (modelNames.has(meta.typeName)) {
        relations[fieldName] = meta.typeName;
      }
    }
    if (Object.keys(relations).length > 0) {
      modelRelations[modelName] = relations;
    }
  }

  return { models, modelRelations, modelScopes };
}

function validateModelDefinitions(
  modelName: string,
  configs: GeneratedEncryptedFieldConfig[],
  fields: Map<string, { typeName: string; isList: boolean; isNullable: boolean }>,
): void {
  const declaredEncryptedColumns = new Set<string>();

  for (const config of configs) {
    const isNestedPath = config.fieldPath !== config.sourceField;
    if (!isNestedPath) {
      if (!config.encryptedField) {
        throw new Error(
          `${modelName}.${config.sourceField}: top-level @encrypted field must declare "encryptedField"`,
        );
      }
      const encFieldMeta = fields.get(config.encryptedField);
      if (!encFieldMeta || encFieldMeta.typeName !== 'String' || encFieldMeta.isList) {
        throw new Error(
          `${modelName}.${config.sourceField}: paired encryptedField "${config.encryptedField}" must be a scalar String column`,
        );
      }
      declaredEncryptedColumns.add(config.encryptedField);
    }

    if (config.hashField) {
      const hashMeta = fields.get(config.hashField);
      if (!hashMeta || hashMeta.typeName !== 'String' || hashMeta.isList) {
        throw new Error(
          `${modelName}.${config.sourceField}: paired hashField "${config.hashField}" must be a scalar String column`,
        );
      }
      if (hashMeta.isNullable) {
        config.hashFieldNullable = true;
      }
    }

    if (config.searchTokenTargetField) {
      const targetMeta = fields.get(config.searchTokenTargetField);
      if (!targetMeta || targetMeta.typeName !== 'String' || !targetMeta.isList) {
        throw new Error(
          `${modelName}.${config.sourceField}: searchTokenTargetField "${config.searchTokenTargetField}" must be a String[] column`,
        );
      }
    }
  }

  for (const fieldName of fields.keys()) {
    if (fieldName.endsWith('Encrypted') && !declaredEncryptedColumns.has(fieldName)) {
      throw new Error(
        `${modelName}.${fieldName}: column ends with "Encrypted" but has no paired /// @encrypted(...) marker on its plain field`,
      );
    }
  }
}

export function generatePrismaEncryptedFieldsRegistry(schemaDir: string, outputPath: string): void {
  const schemaPaths = readdirSync(schemaDir, { recursive: true, encoding: 'utf8' })
    .filter((filePath) => filePath.endsWith('.prisma'))
    .sort();

  const files = schemaPaths.map((relativePath) => {
    const fullPath = join(schemaDir, relativePath);
    return { path: fullPath, content: readFileSync(fullPath, 'utf8') };
  });

  const registry = parsePrismaEncryptedSchemaFiles(files);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(
    outputPath,
    [
      '/* eslint-disable */',
      '// Generated by scripts/generate-prisma-encrypted-fields.ts. Do not edit.',
      `import type { EncryptedFieldRegistry } from '../../security/encryption.types.js';`,
      '',
      `export const encryptedFieldRegistry: EncryptedFieldRegistry = ${JSON.stringify(registry, null, 2)};`,
      '',
    ].join('\n'),
  );
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  const [schemaDir, outputPath] = process.argv.slice(2);
  if (!schemaDir || !outputPath) {
    process.stderr.write(
      'Usage: tsx scripts/generate-prisma-encrypted-fields.ts <schemaDir> <outputPath>\n',
    );
    process.exit(1);
  }
  generatePrismaEncryptedFieldsRegistry(schemaDir, outputPath);
}
