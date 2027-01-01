import { positiveIntEnv } from '@nestjs-fastify-nx/shared';

export interface OrganizationPurgeBatches {
  readonly batchSize: number;
  readonly maxBatches: number;
}

export const organizationPurgeBatches = (): OrganizationPurgeBatches => ({
  batchSize: positiveIntEnv('ORGANIZATION_PURGE_BATCH_SIZE', 100),
  maxBatches: positiveIntEnv('ORGANIZATION_PURGE_MAX_BATCHES', 100),
});
