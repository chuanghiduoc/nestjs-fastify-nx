import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { positiveIntEnv, runBatchedPurge } from '@nestjs-fastify-nx/shared';

@Injectable()
export class OutboxRetentionService {
  private readonly logger = new Logger(OutboxRetentionService.name);
  // Read as instance fields, not module-level constants: a module-level positiveIntEnv() runs while
  // the import graph is evaluated, which is BEFORE ConfigModule.forRoot() parses .env into
  // process.env — so every one of these knobs silently fell back to its default.
  private readonly batchSize = positiveIntEnv('OUTBOX_PURGE_BATCH_SIZE', 1_000);
  private readonly maxBatches = positiveIntEnv('OUTBOX_PURGE_MAX_BATCHES', 200);
  private readonly retentionDays = positiveIntEnv('OUTBOX_RETENTION_DAYS', 7);
  private readonly maxAttempts = positiveIntEnv('OUTBOX_MAX_ATTEMPTS', 10);
  private readonly parkedRetentionDays = positiveIntEnv('OUTBOX_PARKED_RETENTION_DAYS', 30);

  constructor(private readonly prisma: PrismaService) {}

  purgeProcessed(): Promise<number> {
    return runBatchedPurge({
      label: 'Outbox purge',
      logger: this.logger,
      batchSize: this.batchSize,
      maxBatches: this.maxBatches,
      purgeBatch: (batchSize) => this.dropProcessed(batchSize),
    });
  }

  purgeParked(): Promise<number> {
    return runBatchedPurge({
      label: 'Parked outbox purge',
      logger: this.logger,
      batchSize: this.batchSize,
      maxBatches: this.maxBatches,
      purgeBatch: (batchSize) => this.dropParked(batchSize),
    });
  }

  private async dropProcessed(batchSize: number): Promise<number> {
    const client = this.prisma.writeTarget();
    const { affectedRows } = await client.execute(
      client.raw.sql`
        DELETE FROM "outbox_events"
         WHERE id IN (
           SELECT id FROM "outbox_events"
            WHERE "createdAt" < NOW() - make_interval(days => ${this.retentionDays})
              AND "processedAt" IS NOT NULL
            LIMIT ${batchSize}
         )`
        .affectedCount()
        .build(),
    );
    return affectedRows;
  }

  private async dropParked(batchSize: number): Promise<number> {
    const client = this.prisma.writeTarget();
    const { id, eventType, attempts, lastError } = client.sql.public.outbox_events.columns;
    const dropped = await client.query(
      client.raw.sql`
      DELETE FROM "outbox_events"
       WHERE id IN (
         SELECT id FROM "outbox_events"
          WHERE "processedAt" IS NULL
            AND attempts >= ${this.maxAttempts}
            AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= NOW())
            AND "createdAt" < NOW() - make_interval(days => ${this.parkedRetentionDays})
          ORDER BY "createdAt"
          LIMIT ${batchSize}
       )
      RETURNING id, "eventType", attempts, "lastError"`
        .returnsRow({ id, eventType, attempts, lastError })
        .build(),
    );

    for (const { id: outboxId, ...row } of dropped) {
      this.logger.warn(
        { outboxId, ...row },
        'Dropping permanently-parked outbox row past its retention window',
      );
    }
    return dropped.length;
  }
}
