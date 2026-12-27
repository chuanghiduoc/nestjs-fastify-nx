import { Injectable, Logger } from '@nestjs/common';
import type { HealthIndicatorResult } from '@nestjs/terminus';
import { HealthIndicatorService } from '@nestjs/terminus';
import { positiveIntEnv } from '@nestjs-fastify-nx/shared';
import { PrismaService } from './prisma.service';

type LagRow = { lag_seconds: number | null; is_replica: boolean };

// Sanitized marker — raw libpq errors leak connection string segments and topology.
const SANITIZED_ERROR = 'probe_failed';

@Injectable()
export class PrismaReplicationLagHealthIndicator {
  private readonly logger = new Logger(PrismaReplicationLagHealthIndicator.name);
  private readonly lagThresholdSeconds =
    positiveIntEnv('DB_REPLICATION_LAG_THRESHOLD_MS', 30_000) / 1_000;

  constructor(
    private readonly healthIndicator: HealthIndicatorService,
    private readonly prisma: PrismaService,
  ) {}

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicator.check(key);

    if (!this.prisma.hasReplica) {
      return indicator.up({ replicaConfigured: false });
    }

    const { dbRead } = this.prisma;
    let rows: LagRow[];
    try {
      rows = await dbRead.query(
        dbRead.raw.sql`
         SELECT
           CASE
             WHEN EXISTS (SELECT 1 FROM pg_stat_wal_receiver)
               AND pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn() THEN 0::float
             ELSE EXTRACT(EPOCH FROM (NOW() - pg_last_xact_replay_timestamp()))::float
           END AS lag_seconds,
           pg_is_in_recovery() AS is_replica`
          .returnsRow({
            lag_seconds: { codecId: 'pg/float8@1', nullable: true },
            is_replica: 'pg/bool@1',
          })
          .build(),
      );
    } catch (err) {
      this.logger.warn({ err }, 'replica readiness probe failed');
      return indicator.down({ error: SANITIZED_ERROR, message: 'Replica unreachable' });
    }

    // pg_is_in_recovery() = false after failover promotion: node accepted writes, lag appears 0.
    // Fail loudly to prevent silently routing reads to an ex-replica primary.
    if (!rows[0]?.is_replica) {
      return indicator.down({
        is_replica: false,
        message: 'DATABASE_REPLICA_URL points at a node that is no longer in recovery (promoted?)',
      });
    }

    const lag = rows[0]?.lag_seconds;
    if (lag === null || lag === undefined) {
      return indicator.down({
        lag: null,
        threshold: this.lagThresholdSeconds,
        message: 'Replica has not replayed any WAL since startup — replication may be disconnected',
      });
    }

    if (lag > this.lagThresholdSeconds) {
      return indicator.down({
        lag,
        threshold: this.lagThresholdSeconds,
        message: 'Replication lag too high',
      });
    }

    return indicator.up({ lag, threshold: this.lagThresholdSeconds });
  }
}
