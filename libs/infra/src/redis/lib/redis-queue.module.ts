import { Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { redisReconnectStrategy } from '@nestjs-fastify-nx/shared';
import Redis from 'ioredis';
import { closeQuietly } from './close-quietly';
import { QUEUE_COMMAND_OPTIONS, queueRedisBackend } from './queue-connection';

/**
 * DI token for the shared ioredis client connected to the BullMQ Redis
 * instance. Injecting this avoids opening a second connection for
 * idempotency guards (e.g. SETNX email dedup key) that live in processors.
 *
 * Consumers inject `Redis` directly — the wrapper class is an implementation
 * detail; the token still resolves to the underlying ioredis instance.
 */
export const REDIS_QUEUE_CLIENT = 'REDIS_QUEUE_CLIENT';

interface RedisQueueEnv {
  REDIS_QUEUE_HOST: string;
  REDIS_QUEUE_PORT: number;
  REDIS_QUEUE_PREFIX: string;
  REDIS_QUEUE_PASSWORD?: string;
}

/**
 * Wraps the ioredis client used by processors for idempotency guards.
 * Registered as the `REDIS_QUEUE_CLIENT` token so consumers see `Redis`
 * directly; the wrapper exists solely to hook `OnApplicationShutdown` and close
 * the socket on SIGTERM / test teardown — preventing fd leaks on rolling
 * deploys where the raw-factory pattern has no shutdown path.
 */
@Injectable()
export class RedisQueueClientProvider implements OnApplicationShutdown {
  readonly client: Redis;

  constructor(config: ConfigService<RedisQueueEnv, true>) {
    this.client = new Redis({
      host: config.get('REDIS_QUEUE_HOST', { infer: true }),
      port: config.get('REDIS_QUEUE_PORT', { infer: true }),
      password: config.get('REDIS_QUEUE_PASSWORD', { infer: true }),
      ...QUEUE_COMMAND_OPTIONS,
    });
    // Commands surface failures to their callers. Do not print raw ioredis errors on reconnect.
    this.client.on('error', () => undefined);
  }

  async onApplicationShutdown(): Promise<void> {
    await closeQuietly(this.client);
  }
}

@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService<RedisQueueEnv, true>) => {
        const host: string = config.get('REDIS_QUEUE_HOST', { infer: true });
        const port: number = config.get('REDIS_QUEUE_PORT', { infer: true });
        const prefix: string = config.get('REDIS_QUEUE_PREFIX', { infer: true });
        const password = config.get('REDIS_QUEUE_PASSWORD', { infer: true });

        return {
          connection: {
            host,
            port,
            password,
            // Shared baseline for blocking consumers only. Producers override this in the factory.
            maxRetriesPerRequest: null,
            retryStrategy: redisReconnectStrategy,
          },
          backendFactory: queueRedisBackend,
          prefix,
          defaultJobOptions: {
            attempts: 3,
            backoff: { type: 'exponential', delay: 1000 },
            // Keep the 100 most-recent successes and 500 most-recent failures
            // for post-mortem; age cap prevents unbounded growth.
            removeOnComplete: { count: 100, age: 24 * 3600 },
            removeOnFail: { count: 500, age: 7 * 24 * 3600 },
          },
        };
      },
    }),
  ],
  exports: [BullModule],
})
export class RedisQueueModule {}

// Only the worker and scheduler use raw commands. Keep their connection eager because a lazy
// client with offline buffering disabled rejects its very first command, even on a healthy host.
@Module({
  imports: [ConfigModule, RedisQueueModule],
  providers: [
    RedisQueueClientProvider,
    {
      provide: REDIS_QUEUE_CLIENT,
      inject: [RedisQueueClientProvider],
      useFactory: (wrapper: RedisQueueClientProvider): Redis => wrapper.client,
    },
  ],
  exports: [RedisQueueModule, REDIS_QUEUE_CLIENT],
})
export class RedisQueueCommandsModule {}
