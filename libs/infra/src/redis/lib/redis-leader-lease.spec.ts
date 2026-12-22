import { beforeEach, describe, expect, it, vi } from 'vitest';
import type Redis from 'ioredis';
import { LEASE_TTL_MS, RedisLeaderLease } from './redis-leader-lease';

function redisMock() {
  return {
    eval: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  } as unknown as Redis;
}

describe('RedisLeaderLease', () => {
  beforeEach(() => vi.clearAllMocks());

  it('starts as a follower before any tick', () => {
    expect(new RedisLeaderLease({ redis: redisMock(), key: 'k' }).isLeader()).toBe(false);
  });

  it('becomes leader when the lease is acquired', async () => {
    const redis = redisMock();
    vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
    const lease = new RedisLeaderLease({ redis, key: 'bull:scheduler:leader' });

    await lease.tick();

    expect(lease.isLeader()).toBe(true);
    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      'bull:scheduler:leader',
      expect.any(String),
      expect.any(String),
    );
  });

  it('stays a follower when another replica already holds the lease', async () => {
    const redis = redisMock();
    vi.mocked(redis.eval).mockResolvedValueOnce(0 as never);
    const lease = new RedisLeaderLease({ redis, key: 'k' });

    await lease.tick();

    expect(lease.isLeader()).toBe(false);
  });

  it('does not stack a new tick while the previous one is still in flight', async () => {
    const redis = redisMock();
    let release: (value: unknown) => void = () => undefined;
    vi.mocked(redis.eval).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }) as never,
    );
    const lease = new RedisLeaderLease({ redis, key: 'k' });

    const first = lease.tick();
    const second = lease.tick();
    await Promise.resolve();

    expect(redis.eval).toHaveBeenCalledTimes(1);

    release(0);
    await Promise.all([first, second]);
  });

  it('renews via compare-and-extend while leader, without re-acquiring', async () => {
    const redis = redisMock();
    vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
    const lease = new RedisLeaderLease({ redis, key: 'k' });
    await lease.tick();

    vi.mocked(redis.eval).mockClear();
    vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
    await lease.tick();

    expect(redis.eval).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('pexpire'),
      1,
      'k',
      expect.any(String),
      expect.any(String),
    );
    expect(lease.isLeader()).toBe(true);
  });

  it('relinquishes leadership when the renew shows the lease was lost', async () => {
    const redis = redisMock();
    vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
    const lease = new RedisLeaderLease({ redis, key: 'k' });
    await lease.tick();

    vi.mocked(redis.eval).mockResolvedValueOnce(0 as never);
    vi.mocked(redis.eval).mockResolvedValueOnce(0 as never);
    await lease.tick();

    expect(lease.isLeader()).toBe(false);
  });

  it('fails closed (drops leadership) when Redis errors', async () => {
    const redis = redisMock();
    vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
    const onError = vi.fn();
    const lease = new RedisLeaderLease({ redis, key: 'k', onError });
    await lease.tick();

    vi.mocked(redis.eval).mockRejectedValueOnce(new Error('redis down'));
    await lease.tick();

    expect(lease.isLeader()).toBe(false);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('leader election tick failed'));
  });

  it('stops claiming leadership once the lease time passed without a renewal', async () => {
    vi.useFakeTimers();
    try {
      const redis = redisMock();
      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
      const lease = new RedisLeaderLease({ redis, key: 'k' });
      await lease.tick();

      await vi.advanceTimersByTimeAsync(LEASE_TTL_MS - 1);
      expect(lease.isLeader()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(lease.isLeader()).toBe(false);

      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
      await lease.tick();
      expect(lease.isLeader()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases only its own lease on stop', async () => {
    const redis = redisMock();
    vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
    const lease = new RedisLeaderLease({ redis, key: 'k' });
    await lease.tick();

    vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
    await lease.stop();

    expect(redis.eval).toHaveBeenLastCalledWith(
      expect.stringContaining('del'),
      1,
      'k',
      expect.any(String),
    );
    expect(lease.isLeader()).toBe(false);
  });

  it('does not attempt a release when it never held the lease', async () => {
    const redis = redisMock();
    vi.mocked(redis.eval).mockResolvedValueOnce(0 as never);
    const lease = new RedisLeaderLease({ redis, key: 'k' });
    await lease.tick();

    await lease.stop();

    expect(redis.eval).toHaveBeenCalledOnce();
  });

  describe('stop racing an in-flight tick', () => {
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    it('releases a lease acquired by a tick that completed after stop', async () => {
      const redis = redisMock();
      const acquire = deferred<number>();
      vi.mocked(redis.eval).mockReturnValueOnce(acquire.promise as never);
      vi.mocked(redis.eval).mockResolvedValue(1 as never);
      const lease = new RedisLeaderLease({ redis, key: 'k' });

      const ticking = lease.tick();
      const stopping = lease.stop();
      acquire.resolve(1);
      await Promise.all([ticking, stopping]);

      expect(redis.eval).toHaveBeenCalledTimes(2);
      expect(redis.eval).toHaveBeenLastCalledWith(
        expect.stringContaining('del'),
        1,
        'k',
        expect.any(String),
      );
      expect(lease.isLeader()).toBe(false);
    });

    it('waits for an in-flight renew before releasing so the release cannot be overtaken', async () => {
      const redis = redisMock();
      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
      const lease = new RedisLeaderLease({ redis, key: 'k' });
      await lease.tick();

      const renew = deferred<number>();
      vi.mocked(redis.eval).mockReturnValueOnce(renew.promise as never);
      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);

      const ticking = lease.tick();
      const stopping = lease.stop();
      renew.resolve(1);
      await Promise.all([ticking, stopping]);

      const calls = vi.mocked(redis.eval).mock.calls.map((call) => String(call[0]));
      expect(calls).toHaveLength(3);
      expect(calls[1]).toContain('pexpire');
      expect(calls[2]).toContain('del');
      expect(lease.isLeader()).toBe(false);
    });

    it('ignores a tick issued after stop', async () => {
      const redis = redisMock();
      const lease = new RedisLeaderLease({ redis, key: 'k' });
      await lease.stop();

      await lease.tick();

      expect(redis.eval).not.toHaveBeenCalled();
      expect(lease.isLeader()).toBe(false);
    });
  });

  describe('onLeadershipLost', () => {
    it('fires on every true → false transition', async () => {
      const redis = redisMock();
      const onLeadershipLost = vi.fn();
      const lease = new RedisLeaderLease({ redis, key: 'k', onLeadershipLost });

      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
      await lease.tick();
      expect(onLeadershipLost).not.toHaveBeenCalled();

      vi.mocked(redis.eval).mockResolvedValueOnce(0 as never);
      vi.mocked(redis.eval).mockResolvedValueOnce(0 as never);
      await lease.tick();

      expect(onLeadershipLost).toHaveBeenCalledOnce();
    });

    it('does not fire while leadership is merely retained', async () => {
      const redis = redisMock();
      const onLeadershipLost = vi.fn();
      const lease = new RedisLeaderLease({ redis, key: 'k', onLeadershipLost });

      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
      await lease.tick();
      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
      await lease.tick();

      expect(onLeadershipLost).not.toHaveBeenCalled();
    });

    it('does not fire repeatedly while already a follower', async () => {
      const redis = redisMock();
      const onLeadershipLost = vi.fn();
      const lease = new RedisLeaderLease({ redis, key: 'k', onLeadershipLost });

      vi.mocked(redis.eval).mockResolvedValue(0 as never);
      await lease.tick();
      await lease.tick();

      expect(onLeadershipLost).not.toHaveBeenCalled();
    });

    it('fires on stop so a shutting-down replica clears its global-state series', async () => {
      const redis = redisMock();
      const onLeadershipLost = vi.fn();
      const lease = new RedisLeaderLease({ redis, key: 'k', onLeadershipLost });
      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
      await lease.tick();

      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
      await lease.stop();

      expect(onLeadershipLost).toHaveBeenCalledOnce();
    });

    it('keeps the election loop alive when the handler throws', async () => {
      const redis = redisMock();
      const onError = vi.fn();
      const lease = new RedisLeaderLease({
        redis,
        key: 'k',
        onLeadershipLost: () => {
          throw new Error('gauge reset exploded');
        },
        onError,
      });
      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
      await lease.tick();

      vi.mocked(redis.eval).mockResolvedValueOnce(0 as never);
      vi.mocked(redis.eval).mockResolvedValueOnce(1 as never);
      await expect(lease.tick()).resolves.toBeUndefined();

      expect(onError).toHaveBeenCalledWith(
        expect.stringContaining('leadership-lost handler threw'),
      );
      expect(lease.isLeader()).toBe(true);
    });
  });
});
