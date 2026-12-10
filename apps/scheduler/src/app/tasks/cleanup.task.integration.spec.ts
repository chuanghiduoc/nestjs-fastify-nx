import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ClsService } from 'nestjs-cls';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createMigratedTestDatabase } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { CleanupTask } from './cleanup.task';

describe('CleanupTask audit_logs partitions (integration)', () => {
  let database: TestDatabase;
  let prismaService: PrismaService;
  let task: CleanupTask;

  async function expectedPartitions(): Promise<string[]> {
    const rows = await prismaService.db.$queryRaw<{ name: string }[]>`
      SELECT 'audit_logs_' || to_char(
        date_trunc('month', (NOW() + (months_ahead || ' months')::interval) AT TIME ZONE 'UTC'),
        'YYYY_MM'
      ) AS name
      FROM generate_series(0, 2) AS months_ahead
      ORDER BY months_ahead`;
    return rows.map((row) => row.name);
  }

  async function existingPartitions(): Promise<string[]> {
    const rows = await prismaService.db.$queryRaw<{ name: string }[]>`
      SELECT child.relname::text AS name
      FROM pg_inherits
      JOIN pg_class child ON child.oid = pg_inherits.inhrelid
      WHERE pg_inherits.inhparent = 'public.audit_logs'::regclass`;
    return rows.map((row) => row.name);
  }

  async function ensurePartitions(monthsAheadList: number[]): Promise<void> {
    for (const monthsAhead of monthsAheadList) {
      await prismaService.db
        .$executeRaw`SELECT ensure_audit_log_partition(NOW() + (${monthsAhead} || ' months')::interval)`;
    }
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;

    prismaService = new PrismaService(new ClsService(new AsyncLocalStorage()));
    await prismaService.onModuleInit();
    task = new CleanupTask(prismaService, { isLeader: () => true } as never);
  }, 90_000);

  afterAll(async () => {
    await prismaService?.onApplicationShutdown();
    await database?.drop();
  });

  it('creates the partitions of the next two months when only the current one exists', async () => {
    await ensurePartitions([0]);
    const [current, next, afterNext] = await expectedPartitions();
    await prismaService.db.$executeRawUnsafe(`DROP TABLE IF EXISTS public."${next}"`);
    await prismaService.db.$executeRawUnsafe(`DROP TABLE IF EXISTS public."${afterNext}"`);
    const before = await existingPartitions();
    expect(before).toContain(current);
    expect(before).not.toContain(next);
    expect(before).not.toContain(afterNext);

    await task.ensureAuditLogPartitions();

    expect(await existingPartitions()).toEqual(expect.arrayContaining([current, next, afterNext]));
  });
});
