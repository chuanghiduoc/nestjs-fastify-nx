import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extraMigrations } from './single-migration.mjs';

const BASELINE = '20260501000000_init';

describe('extraMigrations', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'migrations-'));
    writeFileSync(join(folder, 'migration_lock.toml'), '');
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('accepts the baseline alone', () => {
    mkdirSync(join(folder, BASELINE));

    expect(extraMigrations(folder)).toEqual([]);
  });

  it('reports a migration next to the baseline', () => {
    mkdirSync(join(folder, BASELINE));
    mkdirSync(join(folder, '20260601000000_add_products'));

    expect(extraMigrations(folder)).toEqual(['20260601000000_add_products']);
  });
});
