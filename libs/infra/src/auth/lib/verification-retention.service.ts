import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { positiveIntEnv, runBatchedPurge } from '@nestjs-fastify-nx/shared';

@Injectable()
export class VerificationRetentionService {
  private readonly logger = new Logger(VerificationRetentionService.name);

  constructor(private readonly prisma: PrismaService) {}

  purgeExpired(): Promise<number> {
    const graceDays = positiveIntEnv('VERIFICATION_PURGE_GRACE_DAYS', 1);
    return runBatchedPurge({
      label: 'Verification purge',
      logger: this.logger,
      batchSize: positiveIntEnv('VERIFICATION_PURGE_BATCH_SIZE', 1_000),
      maxBatches: positiveIntEnv('VERIFICATION_PURGE_MAX_BATCHES', 200),
      purgeBatch: (batchSize) => this.dropExpired(graceDays, batchSize),
    });
  }

  private async dropExpired(graceDays: number, batchSize: number): Promise<number> {
    const client = this.prisma.writeTarget();
    const { affectedRows } = await client.execute(
      client.raw.sql`
        DELETE FROM "verifications"
         WHERE id IN (
           SELECT id FROM "verifications"
            WHERE "expiresAt" < NOW() - make_interval(days => ${graceDays})
            LIMIT ${batchSize}
         )`
        .affectedCount()
        .build(),
    );
    return affectedRows;
  }
}
