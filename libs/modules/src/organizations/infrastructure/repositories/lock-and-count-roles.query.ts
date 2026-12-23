import type { TransactionClient } from '@nestjs-fastify-nx/infra/database';

export async function lockAndCountRoles(
  client: Pick<TransactionClient, '$executeRaw' | 'organizationRole'>,
  organizationId: string,
): Promise<number> {
  const key = `role-creation:${organizationId}`;
  await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  return client.organizationRole.count({ where: { organizationId } });
}
