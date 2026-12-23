import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  refineDatabaseUrlProd,
  refineRedisQueuePasswordProd,
  refineStorageProd,
} from './env-schema';

const example = readFileSync(new URL('../../../../.env.example', import.meta.url), 'utf8');
const database = z.object({ DATABASE_URL: z.string() }).superRefine(refineDatabaseUrlProd);
const queue = z
  .object({ REDIS_QUEUE_PASSWORD: z.string() })
  .superRefine(refineRedisQueuePasswordProd);
const storage = z
  .object({ STORAGE_ACCESS_KEY: z.string(), STORAGE_SECRET_KEY: z.string() })
  .superRefine(refineStorageProd);

function published(name: string): string {
  const value = new RegExp(`^${name}=(.+)$`, 'm').exec(example)?.[1];
  if (!value) throw new Error(`.env.example does not set ${name}`);
  return value;
}

function refusedVariables(schema: z.ZodType, env: Record<string, string>): string[] {
  return schema.safeParse(env).error?.issues.map(({ path }) => path.join('.')) ?? [];
}

describe('credentials that .env.example publishes', () => {
  it.each(['API', 'WORKER', 'SCHEDULER'])('refuses the %s database password', (runtime) => {
    const password = published(`${runtime}_DB_PASSWORD`);
    const env = { DATABASE_URL: `postgresql://app:${password}@postgres:5432/app` };
    expect(refusedVariables(database, env)).toEqual(['DATABASE_URL']);
  });

  it('refuses the DATABASE_URL of a local setup', () => {
    const env = { DATABASE_URL: published('DATABASE_URL') };
    expect(refusedVariables(database, env)).toEqual(['DATABASE_URL']);
  });

  it('refuses the queue password', () => {
    const env = { REDIS_QUEUE_PASSWORD: published('REDIS_QUEUE_PASSWORD') };
    expect(refusedVariables(queue, env)).toEqual(['REDIS_QUEUE_PASSWORD']);
  });

  it('refuses both storage keys', () => {
    const env = {
      STORAGE_ACCESS_KEY: published('STORAGE_ACCESS_KEY'),
      STORAGE_SECRET_KEY: published('STORAGE_SECRET_KEY'),
    };
    expect(refusedVariables(storage, env)).toEqual(['STORAGE_ACCESS_KEY', 'STORAGE_SECRET_KEY']);
  });

  it('accepts private values', () => {
    const url = 'postgresql://app:9f1c2b7e5d3a@postgres:5432/app';
    expect(refusedVariables(database, { DATABASE_URL: url })).toEqual([]);
    expect(refusedVariables(queue, { REDIS_QUEUE_PASSWORD: '3a8e6b0d5c' })).toEqual([]);
  });
});
