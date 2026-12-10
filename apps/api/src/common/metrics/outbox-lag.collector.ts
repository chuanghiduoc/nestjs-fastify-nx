import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { EnvConfig } from '../../config/env.validation';
import { MetricsService } from './metrics.service';
import { MetricsLeaderService } from './metrics-leader.service';

interface OutboxBacklog {
  lag_seconds: number | null;
  parked_events: number;
}

@Injectable()
export class OutboxLagCollector implements OnModuleInit {
  private readonly logger = new Logger(OutboxLagCollector.name);
  private readonly maxAttempts: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: MetricsService,
    private readonly leader: MetricsLeaderService,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.maxAttempts = config.get('OUTBOX_MAX_ATTEMPTS', { infer: true });
  }

  onModuleInit(): void {
    // Without this the ex-leader keeps exporting its final lag value forever — an alert on
    // outbox_lag_seconds would stay latched at whatever it read the moment the lease moved.
    this.leader.onLeadershipLost(() => {
      this.metrics.outboxLagSeconds.reset();
      this.metrics.outboxParkedEvents.reset();
    });
  }

  @Interval(30_000)
  async collect(): Promise<void> {
    // Outbox lag is one global truth read from Postgres — only the leader records it, else every
    // replica sets the same gauge to the same value.
    if (!this.leader.isLeader()) return;

    try {
      const rows = await this.prisma.db.$queryRawUnsafe<OutboxBacklog[]>(
        `SELECT EXTRACT(EPOCH FROM NOW() - MIN("createdAt") FILTER (WHERE attempts < $1))::float
                  AS lag_seconds,
                (COUNT(*) FILTER (WHERE attempts >= $1))::int AS parked_events
           FROM "outbox_events"
          WHERE "processedAt" IS NULL`,
        this.maxAttempts,
      );
      this.metrics.outboxLagSeconds.set(rows[0]?.lag_seconds ?? 0);
      this.metrics.outboxParkedEvents.set(rows[0]?.parked_events ?? 0);
    } catch (err) {
      // Non-fatal — metric is stale until next tick.
      this.logger.warn({ err }, 'Outbox lag collector failed');
    }
  }
}
