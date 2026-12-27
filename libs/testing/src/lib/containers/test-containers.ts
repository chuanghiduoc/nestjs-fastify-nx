import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { RedisContainer } from '@testcontainers/redis';
import { withRuntimeRoleScript } from '../helpers/runtime-roles';
import { composeServiceImage } from './compose-image';

export interface TestContainers {
  postgres: StartedPostgreSqlContainer;
  redis: StartedRedisContainer;
  teardown: () => Promise<void>;
}

const MAX_CONNECTIONS_OF_PARALLEL_WORKERS = 500;

const EPHEMERAL_POSTGRES_COMMAND = [
  'postgres',
  '-c',
  'fsync=off',
  '-c',
  'synchronous_commit=off',
  '-c',
  'full_page_writes=off',
  '-c',
  `max_connections=${MAX_CONNECTIONS_OF_PARALLEL_WORKERS}`,
];

export function ephemeralPostgres(): PostgreSqlContainer {
  const image = composeServiceImage('postgres');
  return withRuntimeRoleScript(
    new PostgreSqlContainer(image).withCommand(EPHEMERAL_POSTGRES_COMMAND),
  );
}

// TESTCONTAINERS_REUSE=true enables container reuse across test runs. Disabled by default for CI.
export async function createTestContainers(): Promise<TestContainers> {
  const reuse = process.env['TESTCONTAINERS_REUSE'] === 'true';

  const pgContainer = ephemeralPostgres();
  const redisContainer = new RedisContainer(composeServiceImage('redis-cache'));

  const [postgresResult, redisResult] = await Promise.allSettled([
    (reuse ? pgContainer.withReuse() : pgContainer).start(),
    (reuse ? redisContainer.withReuse() : redisContainer).start(),
  ]);

  const stopStarted = async (): Promise<void> => {
    if (reuse) return;
    await Promise.allSettled([
      postgresResult.status === 'fulfilled' ? postgresResult.value.stop() : Promise.resolve(),
      redisResult.status === 'fulfilled' ? redisResult.value.stop() : Promise.resolve(),
    ]);
  };

  const resolveOrStop = async <T>(result: PromiseSettledResult<T>): Promise<T> => {
    if (result.status === 'fulfilled') return result.value;
    await stopStarted();
    throw result.reason;
  };

  const postgres = await resolveOrStop(postgresResult);
  const redis = await resolveOrStop(redisResult);

  return {
    postgres,
    redis,
    teardown: async () => {
      if (reuse) return;
      const results = await Promise.allSettled([postgres.stop(), redis.stop()]);
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [String(result.reason)] : [],
      );
      if (failures.length > 0) {
        throw new Error(`Failed to stop test container(s): ${failures.join('; ')}`);
      }
    },
  };
}
