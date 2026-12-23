import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BASELINE = '20260501000000_init';

function extraMigrations(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== BASELINE)
    .map(({ name }) => name);
}

function checksumOf(file) {
  if (!existsSync(file)) return undefined;
  const sql = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  return createHash('sha256').update(sql).digest('hex');
}

export function migrationProblems(folder, frozenMigrations) {
  const frozen = Object.entries(frozenMigrations);
  if (frozen.length === 0) {
    return extraMigrations(folder).map(
      (name) =>
        `prisma/migrations/${name}: the boilerplate keeps one migration. Fold it into init.`,
    );
  }
  return frozen
    .filter(([name, checksum]) => checksumOf(join(folder, name, 'migration.sql')) !== checksum)
    .map(
      ([name]) =>
        `prisma/migrations/${name}: a database ran this migration, so it must not change. Restore the file, then write the change as a new migration.`,
    );
}
