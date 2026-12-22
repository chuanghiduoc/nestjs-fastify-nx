import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedMigrations } from './applied-migrations.mjs';

const APPLIED = 'prisma/migrations/20260101000000_init/migration.sql';
const ADDED = 'prisma/migrations/20260201000000_next/migration.sql';
const BASE = 'published';
const ENVIRONMENT = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
);

describe('changedMigrations', () => {
  let repository: string;

  function git(...args: string[]): void {
    execFileSync('git', args, { cwd: repository, env: ENVIRONMENT, stdio: 'pipe' });
  }

  function put(path: string, content: string): void {
    mkdirSync(join(repository, path, '..'), { recursive: true });
    writeFileSync(join(repository, path), content);
  }

  function commit(): void {
    git('add', '--all');
    git('-c', 'user.name=t', '-c', 'user.email=t@t.local', 'commit', '--quiet', '-m', 'x');
  }

  beforeEach(() => {
    repository = mkdtempSync(join(tmpdir(), 'migrations-'));
    git('init', '--quiet');
    git('config', 'core.hooksPath', '.no-hooks');
    git('config', 'core.autocrlf', 'false');
    git('config', 'commit.gpgsign', 'false');
    put(APPLIED, 'CREATE TABLE a ();');
    commit();
    git('branch', BASE);
  });

  afterEach(() => {
    rmSync(repository, { recursive: true, force: true });
  });

  it('accepts a new migration, also when a later commit changes it', () => {
    put(ADDED, 'CREATE TABLE b ();');
    commit();
    put(ADDED, 'CREATE TABLE c ();');
    commit();

    expect(changedMigrations(repository, BASE)).toEqual([]);
  });

  it('reports a published migration that a commit edits', () => {
    put(APPLIED, 'CREATE TABLE a (id int);');
    commit();

    expect(changedMigrations(repository, BASE)).toEqual([APPLIED]);
  });

  it('reports a published migration that a commit moves', () => {
    mkdirSync(join(repository, ADDED, '..'), { recursive: true });
    renameSync(join(repository, APPLIED), join(repository, ADDED));
    commit();

    expect(changedMigrations(repository, BASE)).toEqual([APPLIED]);
  });

  it('fails when the base does not exist', () => {
    expect(() => changedMigrations(repository, 'absent')).toThrow();
  });
});
