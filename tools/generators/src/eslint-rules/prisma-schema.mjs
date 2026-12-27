import { readFileSync, readdirSync } from 'node:fs';

const MODEL_BLOCK = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
const FIELD_LINE = /^\s*(\w+)\s+(\w+)(\[\])?\??(\s|$)/;
const TABLE_MAP = /^\s*@@map\(\s*"([^"]+)"\s*\)/m;
const TENANT_COLUMN = /^\s*organizationId\s/m;
const TENANT_TABLE = /ALTER TABLE (?:"\w+"\.)?"(\w+)" ENABLE ROW LEVEL SECURITY/g;
const ESCAPED_QUOTE = /\\"/g;

export const SCHEMA_URL = new URL('../../../../prisma/contract.prisma', import.meta.url);
const MIGRATIONS_URL = new URL('../../../../prisma/migrations/app/', import.meta.url);

function modelBlocks(text) {
  return [...text.matchAll(MODEL_BLOCK)].map(([, name, body]) => ({ name, body }));
}

function relationFields(body, modelNames) {
  const relations = new Map();
  for (const line of body.split('\n')) {
    const match = FIELD_LINE.exec(line);
    if (!match) continue;
    const [, field, type] = match;
    if (modelNames.has(type)) relations.set(field, type);
  }
  return relations;
}

export function parsePrismaSchema(text) {
  const blocks = modelBlocks(text);
  const modelNames = new Set(blocks.map((block) => block.name));
  const models = new Map();
  for (const { name, body } of blocks) {
    models.set(name, {
      table: TABLE_MAP.exec(body)?.[1] ?? name,
      relations: relationFields(body, modelNames),
      hasTenant: TENANT_COLUMN.test(body),
    });
  }
  return models;
}

export function loadTenantTables() {
  const migrations = readdirSync(MIGRATIONS_URL, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) =>
      readFileSync(new URL(`${name}/ops.json`, MIGRATIONS_URL), 'utf8').replace(ESCAPED_QUOTE, '"'),
    );
  return new Set(
    migrations.flatMap((sql) => [...sql.matchAll(TENANT_TABLE)].map(([, table]) => table)),
  );
}

export function assertTenantTablesAreProtected(models, protectedTables, reasons) {
  for (const [model, { table, hasTenant }] of models) {
    const isProtected = protectedTables.has(table);
    if (hasTenant && !isProtected && !reasons[model]) {
      throw new Error(
        `Table "${table}" has an organizationId column but no row-level security. Add ENABLE ROW LEVEL SECURITY and a policy to the migration, or state the reason in TABLES_WITHOUT_RLS.`,
      );
    }
    if (isProtected && reasons[model]) {
      throw new Error(`${model} has row-level security. Remove it from TABLES_WITHOUT_RLS.`);
    }
  }
}

export function loadPrismaSchema(url = SCHEMA_URL) {
  return parsePrismaSchema(readFileSync(url, 'utf8'));
}
