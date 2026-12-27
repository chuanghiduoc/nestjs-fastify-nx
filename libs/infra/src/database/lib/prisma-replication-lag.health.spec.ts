import { describe, it, expect, vi } from 'vitest';
import { HealthIndicatorService } from '@nestjs/terminus';
import { rawSqlStub } from '@nestjs-fastify-nx/testing';
import { PrismaReplicationLagHealthIndicator } from './prisma-replication-lag.health';
import type { PrismaService } from './prisma.service';

type LagRow = { lag_seconds: number | null; is_replica: boolean };

function makePrisma(overrides: {
  hasReplica?: boolean;
  queryResult?: LagRow[];
  queryThrows?: Error;
}): PrismaService {
  const { hasReplica = true, queryResult, queryThrows } = overrides;

  const dbRead = {
    raw: rawSqlStub(),
    query: queryThrows
      ? () => Promise.reject(queryThrows)
      : () => Promise.resolve(queryResult ?? []),
  };

  return { hasReplica, dbRead } as unknown as PrismaService;
}

function makeIndicator(prisma: PrismaService): PrismaReplicationLagHealthIndicator {
  return new PrismaReplicationLagHealthIndicator(new HealthIndicatorService(), prisma);
}

describe('PrismaReplicationLagHealthIndicator', () => {
  it('returns healthy with replicaConfigured:false when hasReplica is false', async () => {
    const indicator = makeIndicator(makePrisma({ hasReplica: false }));

    const result = await indicator.isHealthy('replication_lag');

    expect(result['replication_lag'].status).toBe('up');
    expect(result['replication_lag']).toMatchObject({ replicaConfigured: false });
  });

  it('returns healthy with lag when replica is in recovery and lag <= 30', async () => {
    const indicator = makeIndicator(
      makePrisma({ queryResult: [{ lag_seconds: 0.42, is_replica: true }] }),
    );

    const result = await indicator.isHealthy('replication_lag');

    expect(result['replication_lag'].status).toBe('up');
    expect(result['replication_lag']).toMatchObject({ lag: 0.42 });
  });

  it('asks the replica to report no lag when a connected receiver has replayed all WAL', async () => {
    const query = vi.fn().mockResolvedValue([{ lag_seconds: 0, is_replica: true }]);
    const indicator = makeIndicator({
      hasReplica: true,
      dbRead: { raw: rawSqlStub(), query },
    } as unknown as PrismaService);

    const result = await indicator.isHealthy('replication_lag');

    expect(result['replication_lag'].status).toBe('up');
    const [{ text: sql }] = query.mock.calls[0] as [{ text: string }];
    expect(sql).toContain('pg_stat_wal_receiver');
    expect(sql).toContain('pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn()');
  });

  it('reports down when a replica has replayed no WAL since startup (null lag)', async () => {
    const indicator = makeIndicator(
      makePrisma({ queryResult: [{ lag_seconds: null, is_replica: true }] }),
    );

    const result = await indicator.isHealthy('replication_lag');

    expect(result['replication_lag'].status).toBe('down');
    expect(result['replication_lag']).toMatchObject({
      lag: null,
      message: expect.stringContaining('has not replayed any WAL'),
    });
  });

  it('reports down when the probe returns no row at all', async () => {
    const indicator = makeIndicator(makePrisma({ queryResult: [] }));

    const result = await indicator.isHealthy('replication_lag');

    expect(result['replication_lag'].status).toBe('down');
  });

  it('reports down when is_replica is false (promoted node)', async () => {
    const indicator = makeIndicator(
      makePrisma({ queryResult: [{ lag_seconds: 0, is_replica: false }] }),
    );

    const result = await indicator.isHealthy('replication_lag');

    expect(result['replication_lag'].status).toBe('down');
    expect(result['replication_lag']).toMatchObject({
      message: expect.stringContaining('no longer in recovery'),
    });
  });

  it('reports down when lag exceeds 30 seconds', async () => {
    const indicator = makeIndicator(
      makePrisma({ queryResult: [{ lag_seconds: 45.1, is_replica: true }] }),
    );

    const result = await indicator.isHealthy('replication_lag');

    expect(result['replication_lag'].status).toBe('down');
    expect(result['replication_lag']).toMatchObject({
      message: expect.stringContaining('lag too high'),
    });
  });

  it('reports down when replica query throws (unreachable)', async () => {
    const indicator = makeIndicator(makePrisma({ queryThrows: new Error('ECONNREFUSED') }));

    const result = await indicator.isHealthy('replication_lag');

    expect(result['replication_lag'].status).toBe('down');
    expect(result['replication_lag']).toMatchObject({
      message: expect.stringContaining('unreachable'),
    });
  });
});
