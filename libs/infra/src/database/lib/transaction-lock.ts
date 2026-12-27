import type { DatabaseQueries } from './prisma-types';

export async function holdTransactionLock(client: DatabaseQueries, name: string): Promise<void> {
  await client.execute(
    client.raw.sql`SELECT pg_advisory_xact_lock(hashtextextended(${name}, 0))`
      .affectedCount()
      .build(),
  );
}
