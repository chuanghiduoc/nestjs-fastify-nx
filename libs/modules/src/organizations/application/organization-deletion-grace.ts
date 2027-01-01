import { positiveIntEnv } from '@nestjs-fastify-nx/shared';

const DAY_MS = 24 * 60 * 60 * 1000;

export const deletionGraceDays = (): number =>
  positiveIntEnv('ORGANIZATION_DELETION_GRACE_DAYS', 7);

export const deleteAfterGracePeriod = (start: Date): Date =>
  new Date(start.getTime() + deletionGraceDays() * DAY_MS);
