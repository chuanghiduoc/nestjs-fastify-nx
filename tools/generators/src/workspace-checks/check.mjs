import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { undeclaredEnvReads } from './env-reads.mjs';
import { loadWorkspaceSources, misplacedSharedExports } from './shared-exports.mjs';
import { extraMigrations } from './single-migration.mjs';

const WORKSPACE_ROOT = resolve(import.meta.dirname, '../../../..');

const barrel = readFileSync(resolve(WORKSPACE_ROOT, 'libs/shared/src/index.ts'), 'utf8');
const sources = loadWorkspaceSources(WORKSPACE_ROOT);
const problems = [
  ...extraMigrations(resolve(WORKSPACE_ROOT, 'prisma/migrations')).map(
    (name) => `prisma/migrations/${name}: the boilerplate keeps one migration. Fold it into init.`,
  ),
  ...misplacedSharedExports(barrel, sources).map((problem) => `libs/shared: ${problem}`),
  ...undeclaredEnvReads(sources),
];

if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 1;
}
