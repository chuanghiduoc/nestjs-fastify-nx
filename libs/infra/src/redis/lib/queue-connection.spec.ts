import { describe, expect, it, vi } from 'vitest';
import { createRedisBackend, isRedisInstance } from 'bullmq';
import { queueRedisBackend } from './queue-connection';

vi.mock('bullmq', () => ({
  createRedisBackend: vi.fn(() => ({
    close: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
  })),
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

  it('disconnects the producer if offline Redis rejects QUIT during teardown', async () => {
    const close = vi.fn().mockRejectedValue(new Error('offline queue disabled'));
    const disconnect = vi.fn().mockResolvedValue(undefined);
    vi.mocked(createRedisBackend).mockReturnValueOnce({
      close,
      disconnect,
    } as unknown as ReturnType<typeof createRedisBackend>);
    const backend = queueRedisBackend('mail', options, { blocking: false });
    await backend.close();
    expect(close).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('keeps graceful and forced shutdown semantics when the producer closes', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const disconnect = vi.fn();
    vi.mocked(createRedisBackend).mockReturnValueOnce({
      close,
      disconnect,
    } as unknown as ReturnType<typeof createRedisBackend>);
    const backend = queueRedisBackend('mail', options, { blocking: false });
    await backend.close(true);
    expect(close).toHaveBeenCalledWith(true);
    expect(disconnect).not.toHaveBeenCalled();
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
