import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PROJECT } from '../eslint-rules/project.map.mjs';
import { undeclaredEnvReads } from './env-reads.mjs';
import { loadWorkspaceSources, misplacedSharedExports } from './shared-exports.mjs';
import { migrationProblems } from './single-migration.mjs';
import { unwiredCode } from './wiring.mjs';

const WORKSPACE_ROOT = resolve(import.meta.dirname, '../../../..');

const barrel = readFileSync(resolve(WORKSPACE_ROOT, 'libs/shared/src/index.ts'), 'utf8');
const sources = loadWorkspaceSources(WORKSPACE_ROOT);
const problems = [
  ...migrationProblems(resolve(WORKSPACE_ROOT, 'prisma/migrations/app'), PROJECT.frozenMigrations),
  ...misplacedSharedExports(barrel, sources).map((problem) => `libs/shared: ${problem}`),
  ...undeclaredEnvReads(sources),
  ...unwiredCode(sources),
];

if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 1;
}
