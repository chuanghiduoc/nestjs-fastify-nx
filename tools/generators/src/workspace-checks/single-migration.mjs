import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BASELINE = '20260501T0000_init';

function extraMigrations(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => /^\d{8}T/.test(entry.name) && entry.name !== BASELINE)
    .map(({ name }) => name);
}

function checksumOf(file) {
  if (!existsSync(file)) return undefined;
  const operations = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  return createHash('sha256').update(operations).digest('hex');
}

export function migrationProblems(folder, frozenMigrations) {
  const frozen = Object.entries(frozenMigrations);
  if (frozen.length === 0) {
    return extraMigrations(folder).map(
      (name) =>
        `prisma/migrations/app/${name}: the boilerplate keeps one migration. Run pnpm db:fold-init.`,
    );
  }
  return frozen
    .filter(([name, checksum]) => checksumOf(join(folder, name, 'ops.json')) !== checksum)
    .map(
      ([name]) =>
        `prisma/migrations/app/${name}: a database ran this migration, so it must not change. Restore the file, then write the change as a new migration.`,
    );
}
