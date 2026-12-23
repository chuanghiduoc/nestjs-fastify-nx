import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../../../..');
const MEGABYTE = 1024 ** 2;
const REDIS_WITHOUT_DATA = 28 * MEGABYTE;
const REQUIRED = {
  APP_IMAGE: `example.invalid/app@sha256:${'0'.repeat(64)}`,
  MIGRATION_IMAGE: `example.invalid/migration@sha256:${'0'.repeat(64)}`,
  STORAGE_PUBLIC_ENDPOINT: 'https://storage.example.invalid',
  ...Object.fromEntries(
    [
      'POSTGRES_ADMIN_USER',
      'POSTGRES_ADMIN_PASSWORD',
      'API_DB_PASSWORD',
      'WORKER_DB_PASSWORD',
      'SCHEDULER_DB_PASSWORD',
      'REDIS_CACHE_PASSWORD',
      'REDIS_QUEUE_PASSWORD',
      'GARAGE_ADMIN_TOKEN',
      'GARAGE_RPC_SECRET',
    ].map((name) => [name, 'dummy']),
  ),
};

interface RedisCache {
  command: string[];
  mem_limit: string;
}

describe('redis-cache', { timeout: 30_000 }, () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'audit-sup-09-'));
    cpSync(resolve(ROOT, 'docker'), join(folder, 'docker'), { recursive: true });
    cpSync(resolve(ROOT, '.env.example'), join(folder, '.env'));
    for (const runtime of ['api', 'worker', 'scheduler', 'migration']) {
      writeFileSync(join(folder, `.env.${runtime}`), '');
    }
  });

  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it.each([
    ['development', ['compose.yml', 'compose.dev.yml']],
    ['production', ['compose.yml', 'compose.prod.yml']],
    ['lite', ['compose.yml', 'compose.prod.yml', 'compose.lite.yml']],
  ])('evicts keys before the %s container reaches its limit', (_name, overlays) => {
    const files = overlays.flatMap((name) => ['--file', `docker/${name}`]);
    const rendered = execFileSync(
      'docker',
      ['compose', '--env-file', '.env', ...files, 'config', '--format', 'json'],
      { cwd: folder, encoding: 'utf8', env: { ...process.env, ...REQUIRED } },
    );
    const redis: RedisCache = JSON.parse(rendered).services['redis-cache'];
    const option = (name: string) => redis.command[redis.command.indexOf(name) + 1];

    expect(redis.command).toContain('--maxmemory');
    expect(option('--maxmemory-policy')).toBe('allkeys-lru');
    expect(Number.parseInt(option('--maxmemory'), 10) * MEGABYTE).toBeLessThanOrEqual(
      Number(redis.mem_limit) - REDIS_WITHOUT_DATA,
    );
  });
});
