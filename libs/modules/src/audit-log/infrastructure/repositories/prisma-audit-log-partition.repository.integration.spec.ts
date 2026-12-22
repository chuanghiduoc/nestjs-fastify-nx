import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createMigratedTestDatabase } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { EnsureAuditLogPartitionsHandler } from '../../application/commands/ensure-audit-log-partitions';
import { PurgeAuditLogPartitionsHandler } from '../../application/commands/purge-audit-log-partitions';
import { PrismaAuditLogPartitionRepository } from './prisma-audit-log-partition.repository';

describe('PrismaAuditLogPartitionRepository (integration)', () => {
  let database: TestDatabase;
  let prismaService: PrismaService;
  let repository: PrismaAuditLogPartitionRepository;

  async function partitionNames(firstMonth: number, lastMonth: number): Promise<string[]> {
    const rows = await prismaService.db.$queryRaw<{ name: string }[]>`
      SELECT 'audit_logs_' || to_char(
        date_trunc('month', NOW() AT TIME ZONE 'UTC') + (months_ahead || ' months')::interval,
        'YYYY_MM'
      ) AS name
      FROM generate_series(${firstMonth}::int, ${lastMonth}::int) AS months_ahead
      ORDER BY months_ahead`;
    return rows.map((row) => row.name);
  }

  async function existingPartitions(): Promise<string[]> {
    const rows = await prismaService.db.$queryRaw<{ name: string }[]>`
      SELECT child.relname::text AS name
      FROM pg_inherits
      JOIN pg_class child ON child.oid = pg_inherits.inhrelid
      WHERE pg_inherits.inhparent = 'public.audit_logs'::regclass`;
    return rows.map((row) => row.name).sort();
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;

    prismaService = new PrismaService();
    await prismaService.onModuleInit();
    repository = new PrismaAuditLogPartitionRepository(prismaService);
  }, 90_000);

  afterAll(async () => {
    await prismaService?.onApplicationShutdown();
    await database?.drop();
  });

  it('creates the partitions of the next two months when only the current one exists', async () => {
    const [current, next, afterNext] = await partitionNames(0, 2);
    await prismaService.db.$executeRawUnsafe(`DROP TABLE IF EXISTS public."${next}"`);
    await prismaService.db.$executeRawUnsafe(`DROP TABLE IF EXISTS public."${afterNext}"`);
    const before = await existingPartitions();
    expect(before).toContain(current);
    expect(before).not.toContain(next);
    expect(before).not.toContain(afterNext);

    await new EnsureAuditLogPartitionsHandler(repository).execute();

    expect(await existingPartitions()).toEqual(expect.arrayContaining([current, next, afterNext]));
  });

  it('keeps the active month and the eleven months before it', async () => {
    const [expired, oldestKept] = await partitionNames(-12, -11);
    await prismaService.db.$executeRaw`
      SELECT ensure_audit_log_partition(
        (date_trunc('month', NOW() AT TIME ZONE 'UTC') - INTERVAL '12 months') AT TIME ZONE 'UTC')`;
    await prismaService.db.$executeRaw`
      SELECT ensure_audit_log_partition(
        (date_trunc('month', NOW() AT TIME ZONE 'UTC') - INTERVAL '11 months') AT TIME ZONE 'UTC')`;
    const before = await existingPartitions();
    expect(before).toEqual(expect.arrayContaining([expired, oldestKept]));

    await expect(new PurgeAuditLogPartitionsHandler(repository).execute()).resolves.toBe(1);

    expect(await existingPartitions()).toEqual(before.filter((name) => name !== expired));
  });
}, 90_000);
