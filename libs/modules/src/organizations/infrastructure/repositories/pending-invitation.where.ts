import type { ModelFields, RowCondition } from '@nestjs-fastify-nx/infra/database';
import { and } from '@prisma/orm-postgres/orm-client';

export function pendingInvitation(now: Date): (row: ModelFields<'Invitation'>) => RowCondition {
  return (row) => and(row.status.eq('pending'), row.expiresAt.gt(now));
}
