import { describe, expect, it, vi } from 'vitest';
import { createRedisBackend, isRedisInstance } from 'bullmq';
import { queueRedisBackend } from './queue-connection';

vi.mock('bullmq', () => ({
  createRedisBackend: vi.fn(),
  isRedisInstance: vi.fn(() => false),
}));

describe('queue Redis connection policy', () => {
  const connection = Object.freeze({ host: 'queue.test', port: 6380, maxRetriesPerRequest: null });
  const options = Object.freeze({ connection, prefix: 'jobs' });

  it('fails fast for producers without mutating options shared with a worker', () => {
    queueRedisBackend('mail', options, { blocking: false });
    expect(createRedisBackend).toHaveBeenLastCalledWith(
      'mail',
      expect.objectContaining({
        prefix: 'jobs',
        skipWaitingForReady: true,
        skipVersionCheck: true,
        connection: expect.objectContaining({
          host: 'queue.test',
          port: 6380,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          autoResendUnfulfilledCommands: false,
          commandTimeout: 2_000,
          socketTimeout: 2_000,
        }),
      }),
      { blocking: false },
    );
    expect(connection.maxRetriesPerRequest).toBeNull();
    expect(connection).not.toHaveProperty('commandTimeout');
  });

  it.each([{ blocking: true }, { withBlockingConnection: true }])(
    'preserves blocking reads and normal startup checks for %o',
    (role) => {
      queueRedisBackend('mail', options, role);
      expect(createRedisBackend).toHaveBeenLastCalledWith('mail', options, role);
    },
  );

  it('does not clone or modify a caller-owned Redis client', () => {
    vi.mocked(isRedisInstance).mockReturnValueOnce(true);
    queueRedisBackend('mail', options);
    expect(createRedisBackend).toHaveBeenLastCalledWith('mail', options, undefined);
  });
});
