import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { changedMigrations } from './applied-migrations.mjs';
import { loadWorkspaceSources, misplacedSharedExports } from './shared-exports.mjs';

const WORKSPACE_ROOT = resolve(import.meta.dirname, '../../../..');
const BASE = process.env['NX_BASE'] || 'origin/main';

const barrel = readFileSync(resolve(WORKSPACE_ROOT, 'libs/shared/src/index.ts'), 'utf8');
const problems = [
  ...changedMigrations(WORKSPACE_ROOT, BASE).map(
    (path) => `${path}: a published migration is frozen. Add a new migration.`,
  ),
  ...misplacedSharedExports(barrel, loadWorkspaceSources(WORKSPACE_ROOT)).map(
    (problem) => `libs/shared: ${problem}`,
  ),
];

if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 1;
}
