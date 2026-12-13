import { createRedisBackend, isRedisInstance } from 'bullmq';
import { redisReconnectStrategy } from '@nestjs-fastify-nx/shared';
import { closeQueueQuietly } from './close-quietly';

// Reconnect in the background, but never buffer an HTTP mutation until a later reconnect.
// A socket can remain open without replying, so retry count alone is not a deadline.
export const QUEUE_COMMAND_OPTIONS = {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  autoResendUnfulfilledCommands: false,
  commandTimeout: 2_000,
  socketTimeout: 2_000,
  connectTimeout: 2_000,
  retryStrategy: redisReconnectStrategy,
} as const;

// BullMQ normally waits for the initial connection without a deadline. In fail-fast mode its
// startup INFO would also fail before the socket is ready and permanently reject initialization.
// Workers and QueueEvents keep their normal startup/version checks and blocking semantics.
export const QUEUE_PRODUCER_OPTIONS = {
  skipWaitingForReady: true,
  skipVersionCheck: true,
} as const;

// Nest shares queue options with both @Processor and @QueueEventsListener. Derive command-only
// options on a copy at the backend boundary, never on the shared connection declaration.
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
  // Nest calls Queue.close() directly. With no Redis at startup (e.g. OpenAPI export),
  // ioredis rejects QUIT before it cancels the reconnect timer. Fall back to a bounded
  // disconnect on this producer only; a shared client still belongs to its caller.
  const close = backend.close.bind(backend);
  backend.close = (force) =>
    closeQueueQuietly({ close: () => close(force), disconnect: () => backend.disconnect() });
  return backend;
};
