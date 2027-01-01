import { Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { DiscoveryModule } from '@nestjs/core';
import { redisReconnectStrategy } from '@nestjs-fastify-nx/shared';
import Redis from 'ioredis';
import { closeQuietly } from './close-quietly';
import {
  QUEUE_COMMAND_OPTIONS,
  queueEndpoint,
  queueRedisBackend,
  type RedisQueueEnv,
} from './queue-connection';
import { QueueConsumers } from './queue-consumers';

/**
 * DI token for the shared ioredis client connected to the BullMQ Redis
 * instance. Injecting this avoids opening a second connection for
 * idempotency guards (e.g. the sent marker of an email) that live in processors.
 *
 * Consumers inject `Redis` directly — the wrapper class is an implementation
 * detail; the token still resolves to the underlying ioredis instance.
 */
export const REDIS_QUEUE_CLIENT = 'REDIS_QUEUE_CLIENT';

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
    this.client = new Redis({ ...queueEndpoint(config), ...QUEUE_COMMAND_OPTIONS });
    this.client.on('error', () => undefined);
  }

  async onApplicationShutdown(): Promise<void> {
    await closeQuietly(this.client);
  }
}

@Module({
  imports: [
    DiscoveryModule,
    BullModule.registerQueue(),
    BullModule.forRootAsync({
      extraOptions: { manualRegistration: true },
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService<RedisQueueEnv, true>) => ({
        connection: {
          ...queueEndpoint(config),
          maxRetriesPerRequest: null,
          retryStrategy: redisReconnectStrategy,
        },
        backendFactory: queueRedisBackend,
        prefix: config.get('REDIS_QUEUE_PREFIX', { infer: true }),
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          // Keep the 100 most-recent successes and 500 most-recent failures
          // for post-mortem; age cap prevents unbounded growth.
          removeOnComplete: { count: 100, age: 24 * 3600 },
          removeOnFail: { count: 500, age: 7 * 24 * 3600 },
        },
      }),
    }),
  ],
  providers: [QueueConsumers],
  exports: [BullModule, QueueConsumers],
})
export class RedisQueueModule {}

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
