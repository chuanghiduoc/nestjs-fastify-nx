import { holdTransactionLock, type DatabaseQueries } from '@nestjs-fastify-nx/infra/database';

export async function lockAndCountRoles(
  client: DatabaseQueries,
  organizationId: string,
): Promise<number> {
  await holdTransactionLock(client, `role-creation:${organizationId}`);
  const { defined } = await client.orm.public.OrganizationRole.where({ organizationId }).aggregate(
    (rows) => ({ defined: rows.count() }),
  );
  return defined;
}
