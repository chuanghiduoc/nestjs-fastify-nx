import type { Logger } from '@nestjs/common';
import type { SqlMiddleware } from '@prisma/orm-postgres/family-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryLogging } from './query-logging';

const QUERY = 'SELECT * FROM "users" WHERE "id" = $1';

type Hook = (...args: unknown[]) => Promise<void>;

function fakeLogger() {
  return { warn: vi.fn(), debug: vi.fn() };
}

async function runStatement(middleware: SqlMiddleware[], latencyMs: number): Promise<void> {
  for (const observer of middleware) {
    const state: Record<string, unknown> = {};
    const ctx = { state: () => state };
    const params = { entries: () => [{ value: 'secret-value' }] };
    await (observer.beforeEncode as Hook).call(observer, { sql: QUERY }, ctx, params);
    const result = { kind: 'statement', latencyMs };
    await (observer.activityEnded as Hook).call(observer, {}, result, ctx);
  }
}

describe('queryLogging', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('DATABASE_SLOW_QUERY_MS', undefined);
    vi.stubEnv('DATABASE_LOG_QUERIES', undefined);
  });

  afterEach(() => vi.unstubAllEnvs());

  it('reports a query above the limit without its parameters', async () => {
    const logger = fakeLogger();
    const middleware = queryLogging(logger as unknown as Logger);

    await runStatement(middleware, 200);
    expect(logger.warn).not.toHaveBeenCalled();

    await runStatement(middleware, 201);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { durationMs: 201, query: QUERY },
      'Slow database query detected',
    );
  });

  it('logs each query with its parameters when development asks for it', async () => {
    vi.stubEnv('DATABASE_LOG_QUERIES', 'true');
    const logger = fakeLogger();

    await runStatement(queryLogging(logger as unknown as Logger), 3);

    expect(logger.debug).toHaveBeenCalledExactlyOnceWith(
      { durationMs: 3, query: QUERY, params: ['secret-value'] },
      'Database query',
    );
  });

  it.each([
    { name: 'in production', env: { NODE_ENV: 'production', DATABASE_LOG_QUERIES: 'true' } },
    { name: 'when the flag is false', env: { NODE_ENV: 'test', DATABASE_LOG_QUERIES: 'false' } },
  ])('never logs the parameters $name', async ({ env }) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const logger = fakeLogger();

    await runStatement(queryLogging(logger as unknown as Logger), 500);

    expect(logger.debug).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret-value');
  });
});
