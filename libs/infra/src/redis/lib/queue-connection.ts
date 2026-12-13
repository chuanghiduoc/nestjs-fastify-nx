import { createRedisBackend, isRedisInstance } from 'bullmq';
import { redisReconnectStrategy } from '@nestjs-fastify-nx/shared';
import { closeQueueQuietly } from './close-quietly';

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
