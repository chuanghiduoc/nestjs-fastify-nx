import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// The inferred @nx/vitest target runs vitest with cwd = projectRoot (not the
// workspace root the old executor used), so `prisma db migrate` can no longer
// find prisma.config.ts via the current directory. Walk up from cwd to the
// directory that actually holds the schema and run the migration there, so the
// call works regardless of which project's test suite invokes it.
export function resolveWorkspaceRoot(): string {
  let dir = process.cwd();
  while (!existsSync(join(dir, 'prisma.config.ts'))) {
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error('Could not locate prisma.config.ts above the current working directory');
    }
    dir = parent;
  }
  return dir;
}

function resolvePrismaCli(): string {
  const resolveFrom = createRequire(import.meta.url);
  const manifestPath = resolveFrom.resolve('prisma/package.json');
  const { bin } = JSON.parse(readFileSync(manifestPath, 'utf8')) as { bin: { prisma: string } };
  return join(dirname(manifestPath), bin.prisma);
}

export function buildMigrationEnv(
  baseEnv: NodeJS.ProcessEnv,
  databaseUrl: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    DATABASE_URL: databaseUrl,
    DATABASE_DIRECT_URL: databaseUrl,
    CI: 'true',
  };
  delete env['DB_PASSWORD_FILE'];
  return env;
}

function runPrisma(databaseUrl: string, args: readonly string[]): void {
  execFileSync(process.execPath, [resolvePrismaCli(), ...args], {
    cwd: resolveWorkspaceRoot(),
    env: buildMigrationEnv(process.env, databaseUrl),
    stdio: 'inherit',
  });
}

export function deployTestMigrations(databaseUrl: string): void {
  runPrisma(databaseUrl, ['db', 'migrate', '--no-advance-ref']);
}

export function verifyTestDatabase(databaseUrl: string): void {
  runPrisma(databaseUrl, ['db', 'verify']);
}
