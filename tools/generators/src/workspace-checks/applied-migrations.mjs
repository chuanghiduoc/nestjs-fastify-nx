import { execFileSync } from 'node:child_process';

const MIGRATIONS = 'prisma/migrations';
const ADDED = 'A';

export function changedMigrations(cwd, base) {
  const output = execFileSync(
    'git',
    ['diff', '--name-status', '--no-renames', `${base}...HEAD`, '--', MIGRATIONS],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'))
    .filter(([status]) => status !== ADDED)
    .map(([, path]) => path);
}
