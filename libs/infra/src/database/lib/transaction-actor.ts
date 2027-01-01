import type { DatabaseQueries } from './prisma-types';

export const ACTOR_SETTING = 'app.actor_id';

export async function bindTransactionActor(client: DatabaseQueries, userId: string): Promise<void> {
  await client.execute(
    client.raw.sql`SELECT set_config(${ACTOR_SETTING}, ${userId}, true)`.affectedCount().build(),
  );
}
