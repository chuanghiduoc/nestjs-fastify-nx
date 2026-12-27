import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrationProblems } from './single-migration.mjs';

const BASELINE = '20260501T0000_init';
const ADDED = '20260601T0000_add_products';
const OPERATIONS = '[\n  { "id": "table.products" }\n]\n';
const CHECKSUM = createHash('sha256').update(OPERATIONS).digest('hex');

describe('migrationProblems', () => {
  let folder: string;

  function addMigration(name: string, operations: string): void {
    mkdirSync(join(folder, name));
    writeFileSync(join(folder, name, 'ops.json'), operations);
  }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'migrations-'));
    addMigration(BASELINE, OPERATIONS);
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('accepts the baseline alone', () => {
    expect(migrationProblems(folder, {})).toEqual([]);
  });

  it('reports a second migration while no migration is frozen', () => {
    addMigration(ADDED, OPERATIONS);

    expect(migrationProblems(folder, {})).toEqual([expect.stringContaining(ADDED)]);
  });

  it('accepts a second migration after the baseline is frozen', () => {
    addMigration(ADDED, OPERATIONS);

    expect(migrationProblems(folder, { [BASELINE]: CHECKSUM })).toEqual([]);
  });

  it('reports a frozen migration that a merge changed', () => {
    writeFileSync(join(folder, BASELINE, 'ops.json'), `${OPERATIONS}[]\n`);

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
    writeFileSync(join(folder, BASELINE, 'ops.json'), OPERATIONS.replaceAll('\n', '\r\n'));

    expect(migrationProblems(folder, { [BASELINE]: CHECKSUM })).toEqual([]);
  });
});
