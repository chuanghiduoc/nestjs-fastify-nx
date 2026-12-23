import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrationProblems } from './single-migration.mjs';

const BASELINE = '20260501000000_init';
const ADDED = '20260601000000_add_products';
const SQL = 'CREATE TABLE "products" ();\n';
const CHECKSUM = createHash('sha256').update(SQL).digest('hex');

describe('migrationProblems', () => {
  let folder: string;

  function addMigration(name: string, sql: string): void {
    mkdirSync(join(folder, name));
    writeFileSync(join(folder, name, 'migration.sql'), sql);
  }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'migrations-'));
    writeFileSync(join(folder, 'migration_lock.toml'), '');
    addMigration(BASELINE, SQL);
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('accepts the baseline alone', () => {
    expect(migrationProblems(folder, {})).toEqual([]);
  });

  it('reports a second migration while no migration is frozen', () => {
    addMigration(ADDED, SQL);

    expect(migrationProblems(folder, {})).toEqual([expect.stringContaining(ADDED)]);
  });

  it('accepts a second migration after the baseline is frozen', () => {
    addMigration(ADDED, SQL);

    expect(migrationProblems(folder, { [BASELINE]: CHECKSUM })).toEqual([]);
  });

  it('reports a frozen migration that a merge changed', () => {
    writeFileSync(join(folder, BASELINE, 'migration.sql'), `${SQL}CREATE INDEX "x";\n`);

    expect(migrationProblems(folder, { [BASELINE]: CHECKSUM })).toEqual([
      expect.stringContaining(BASELINE),
    ]);
  });

  it('reports a frozen migration that is gone', () => {
    expect(migrationProblems(folder, { [BASELINE]: CHECKSUM, [ADDED]: CHECKSUM })).toEqual([
      expect.stringContaining(ADDED),
    ]);
  });

  it('gives the same checksum for a checkout with Windows line endings', () => {
    writeFileSync(join(folder, BASELINE, 'migration.sql'), SQL.replaceAll('\n', '\r\n'));

    expect(migrationProblems(folder, { [BASELINE]: CHECKSUM })).toEqual([]);
  });
});
