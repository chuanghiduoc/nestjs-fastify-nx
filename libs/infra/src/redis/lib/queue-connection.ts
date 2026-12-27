import type { ConfigService } from '@nestjs/config';
import { createRedisBackend, isRedisInstance } from 'bullmq';
import { redisReconnectStrategy } from '@nestjs-fastify-nx/shared';
import { closeQueueQuietly } from './close-quietly';

export interface RedisQueueEnv {
  readonly REDIS_QUEUE_HOST: string;
  readonly REDIS_QUEUE_PORT: number;
  readonly REDIS_QUEUE_PREFIX: string;
  readonly REDIS_QUEUE_PASSWORD?: string;
}

export function queueEndpoint(config: ConfigService<RedisQueueEnv, true>) {
  return {
    host: config.get('REDIS_QUEUE_HOST', { infer: true }),
    port: config.get('REDIS_QUEUE_PORT', { infer: true }),
    password: config.get('REDIS_QUEUE_PASSWORD', { infer: true }),
  };
}

export const QUEUE_COMMAND_OPTIONS = {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  autoResendUnfulfilledCommands: false,
  commandTimeout: 2_000,
  socketTimeout: 2_000,
  connectTimeout: 2_000,
  retryStrategy: redisReconnectStrategy,
} as const;

export const QUEUE_PRODUCER_OPTIONS = {
  skipWaitingForReady: true,
  skipVersionCheck: true,
} as const;

export const queueRedisBackend: typeof createRedisBackend = (name, options, role) => {
  if (role?.blocking || role?.withBlockingConnection || isRedisInstance(options.connection)) {
    return createRedisBackend(name, options, role);
  }
  const backend = createRedisBackend(
    name,
    {
      ...options,
      ...QUEUE_PRODUCER_OPTIONS,
      connection: { ...options.connection, ...QUEUE_COMMAND_OPTIONS },
    },
    role,
  );
  const close = backend.close.bind(backend);
  backend.close = (force) =>
    closeQueueQuietly({ close: () => close(force), disconnect: () => backend.disconnect() });
  return backend;
};
