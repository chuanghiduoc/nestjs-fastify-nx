import { readdirSync } from 'node:fs';

const BASELINE = '20260501000000_init';

export function extraMigrations(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== BASELINE)
    .map(({ name }) => name);
}
