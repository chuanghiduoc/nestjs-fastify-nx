import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { positiveIntEnv, runBatchedPurge } from '@nestjs-fastify-nx/shared';

interface ParkedRow {
  readonly id: string;
  readonly eventType: string;
  readonly attempts: number;
  readonly lastError: string | null;
}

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
      purgeBatch: (batchSize) => this.prisma.writeTarget().$executeRaw`
        DELETE FROM "outbox_events"
         WHERE id IN (
           SELECT id FROM "outbox_events"
            WHERE "createdAt" < NOW() - (${String(this.retentionDays)} || ' days')::interval
              AND "processedAt" IS NOT NULL
            LIMIT ${batchSize}
         )`,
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

  private async dropParked(batchSize: number): Promise<number> {
    const dropped = await this.prisma.writeTarget().$queryRaw<ParkedRow[]>`
      DELETE FROM "outbox_events"
       WHERE id IN (
         SELECT id FROM "outbox_events"
          WHERE "processedAt" IS NULL
            AND attempts >= ${this.maxAttempts}
            AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= NOW())
            AND "createdAt" < NOW() - (${String(this.parkedRetentionDays)} || ' days')::interval
          ORDER BY "createdAt"
          LIMIT ${batchSize}
       )
      RETURNING id, "eventType", attempts, "lastError"`;

    for (const { id, eventType, attempts, lastError } of dropped) {
      this.logger.warn(
        { outboxId: id, eventType, attempts, lastError },
        'Dropping permanently-parked outbox row past its retention window',
      );
    }
    return dropped.length;
  }
}
