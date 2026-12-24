import { describe, it, expect, vi } from 'vitest';
import type { Socket } from 'socket.io';
import type { BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import type Redis from 'ioredis';
import {
  applyWsMessageRateLimit,
  createWsAuthMiddleware,
  releaseWsConnectionLease,
  renewWsConnectionLease,
  revalidateWsSession,
} from './ws-auth.adapter';

function makeSocket(
  overrides: {
    auth?: Record<string, unknown>;
    headers?: Record<string, string>;
    data?: Record<string, unknown>;
    connRemoteAddress?: string;
    handshakeAddress?: string;
  } = {},
) {
  return {
    id: 'socket-1',
    handshake: {
      auth: overrides.auth ?? {},
      headers: overrides.headers ?? {},
      // handshake.address is intentionally NOT set as a default — tests that
      // need it pass it explicitly to confirm it is never consulted.
      ...(overrides.handshakeAddress !== undefined ? { address: overrides.handshakeAddress } : {}),
    },
    // conn.remoteAddress is the raw TCP peer — always present in a real socket.
    conn: {
      remoteAddress: overrides.connRemoteAddress ?? '127.0.0.1',
      readyState: 'open',
      once: vi.fn(),
    },
    data: overrides.data ?? {},
    connected: true,
    on: vi.fn(),
  };
}

function makeAuth(session: unknown) {
  return {
    api: {
      getSession: vi.fn().mockResolvedValue(session),
    },
  } as unknown as BetterAuthInstance;
}

function makeRejectingAuth(error: unknown) {
  return {
    api: {
      getSession: vi.fn().mockRejectedValue(error),
    },
  } as unknown as BetterAuthInstance;
}

function makeRedis(incrResult = 1): Redis {
  return {
    eval: vi.fn().mockResolvedValue(incrResult),
  } as unknown as Redis;
}

const VALID_SESSION = {
  user: { id: 'u1', email: 'a@b.com', role: 'USER', status: 'ACTIVE' },
  session: {
    id: 's1',
    token: 't1',
    expiresAt: new Date(Date.now() + 3_600_000),
  },
};

describe('createWsAuthMiddleware', () => {
  it('calls next with error when no token provided', async () => {
    const auth = makeAuth(null);
    const middleware = createWsAuthMiddleware(auth);
    const socket = makeSocket();
    const next = vi.fn();

    await middleware(socket as unknown as Socket, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('No session credentials') }),
    );
  });

  it('refuses a token that is not a string as a missing credential', async () => {
    const onSessionError = vi.fn();
    const middleware = createWsAuthMiddleware(makeAuth(VALID_SESSION), { onSessionError });
    const socket = makeSocket({ auth: { token: { toString: null } } });
    const next = vi.fn();

    await middleware(socket as unknown as Socket, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('No session credentials') }),
    );
    expect(onSessionError).not.toHaveBeenCalled();
  });

  it('calls next with error when session is invalid', async () => {
    const auth = makeAuth(null);
    const middleware = createWsAuthMiddleware(auth);
    const socket = makeSocket({ auth: { token: 'invalid-token' } });
    const next = vi.fn();

    await middleware(socket as unknown as Socket, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });

  it('calls next with error when user is inactive', async () => {
    // Better Auth's getSession returns `{ user, session }` — fixtures must
    // include both keys so the middleware's structural checks engage.
    const session = {
      user: { id: 'u1', email: 'a@b.com', role: 'USER', status: 'INACTIVE' },
      session: {
        id: 's1',
        token: 't1',
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    };
    const auth = makeAuth(session);
    const middleware = createWsAuthMiddleware(auth);
    const socket = makeSocket({ auth: { token: 'some-token' } });
    const next = vi.fn();

    await middleware(socket as unknown as Socket, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('not active') }),
    );
  });

  it('does not expose session-store errors to the handshake client', async () => {
    const internal = new Error(
      'Invalid `prisma.session.findUnique()` invocation: password authentication failed',
    );
    const onSessionError = vi.fn();
    const middleware = createWsAuthMiddleware(makeRejectingAuth(internal), { onSessionError });
    const socket = makeSocket({ auth: { token: 'some-token' } });
    const next = vi.fn();

    await middleware(socket as unknown as Socket, next);

    expect(onSessionError).toHaveBeenCalledWith(internal);
    const publicError = next.mock.calls[0]?.[0] as Error;
    expect(publicError.message).toBe('SERVICE_UNAVAILABLE: Session validation failed');
    expect(publicError.message).not.toContain('prisma');
    expect(publicError.message).not.toContain('password');
  });

  it('attaches user data and calls next() without error for valid session', async () => {
    const auth = makeAuth(VALID_SESSION);
    const middleware = createWsAuthMiddleware(auth);
    const socket = makeSocket({ auth: { token: 'valid-token' } });
    const next = vi.fn();

    await middleware(socket as unknown as Socket, next);

    expect(next).toHaveBeenCalledWith();
    expect(socket.data['user']).toMatchObject({ userId: 'u1', email: 'a@b.com' });
    expect(auth.api.getSession).toHaveBeenCalledWith(
      expect.objectContaining({ query: { disableCookieCache: true, disableRefresh: true } }),
    );
  });

  it('rejects an expired session even when user is otherwise valid', async () => {
    const session = {
      user: { id: 'u1', email: 'a@b.com', role: 'USER', status: 'ACTIVE' },
      session: {
        id: 's1',
        token: 't1',
        expiresAt: new Date(Date.now() - 1_000),
      },
    };
    const auth = makeAuth(session);
    const middleware = createWsAuthMiddleware(auth);
    const socket = makeSocket({ auth: { token: 'expired-token' } });
    const next = vi.fn();

    await middleware(socket as unknown as Socket, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('expired') }),
    );
  });

  describe('per-IP handshake limit', () => {
    const handshakeLimit = { max: 100, windowMs: 60_000 };

    async function handshake(redis: Redis) {
      const auth = makeAuth(VALID_SESSION);
      const next = vi.fn();
      const middleware = createWsAuthMiddleware(auth, { redis, handshakeLimit });
      await middleware(makeSocket({ auth: { token: 'random' } }) as unknown as Socket, next);
      return { auth, next };
    }

    it('reads no session for an address that used up its handshakes', async () => {
      const redis = { eval: vi.fn().mockResolvedValue([101, 60_000, 1, 60_000]) };

      const { auth, next } = await handshake(redis as unknown as Redis);

      expect(auth.api.getSession).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('TOO_MANY_HANDSHAKES') }),
      );
    });

    it('lets a handshake through when Redis does not answer', async () => {
      const redis = { eval: vi.fn().mockRejectedValue(new Error('down')) };

      const { next } = await handshake(redis as unknown as Redis);

      expect(next).toHaveBeenCalledWith();
    });
  });

  describe('per-IP connection cap', () => {
    it('uses conn.remoteAddress for the Redis key, not handshake.address', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      const middleware = createWsAuthMiddleware(auth, { redis, maxConcurrentPerIp: 50 });

      // Provide a spoofed handshake.address distinct from the real TCP peer.
      // The Redis key must be keyed on conn.remoteAddress (the TCP peer).
      const socket = makeSocket({
        auth: { token: 'tok' },
        connRemoteAddress: '10.0.0.1',
        handshakeAddress: '1.2.3.4', // attacker-controlled via XFF
      });
      const next = vi.fn();

      await middleware(socket as unknown as Socket, next);

      expect(next).toHaveBeenCalledWith();
      expect(redis.eval).toHaveBeenCalledWith(
        expect.any(String),
        1,
        expect.stringContaining('10.0.0.1'),
        expect.any(String),
        '600000',
        'socket-1',
      );
      expect(redis.eval).not.toHaveBeenCalledWith(
        expect.any(String),
        1,
        expect.stringContaining('1.2.3.4'),
        expect.anything(),
      );
    });

    it('counts the addresses of one IPv6 network together', async () => {
      const redis = makeRedis(1);
      const middleware = createWsAuthMiddleware(makeAuth(VALID_SESSION), { redis });

      for (const connRemoteAddress of ['2001:db8:12:34::1', '2001:db8:12:34:ffff::2']) {
        const socket = makeSocket({ auth: { token: 'tok' }, connRemoteAddress });
        await middleware(socket as unknown as Socket, vi.fn());
      }

      const keys = vi.mocked(redis.eval).mock.calls.map(([, , key]) => key);
      expect(keys).toEqual(['ws:conn:2001:db8:12:34::/64', 'ws:conn:2001:db8:12:34::/64']);
    });

    it('ignores a spoofed X-Forwarded-For when trustedProxies is empty (the default)', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      // trustedProxies defaults to [] -> XFF must never be consulted, even when an attacker sends it.
      const middleware = createWsAuthMiddleware(auth, { redis, maxConcurrentPerIp: 50 });
      const socket = makeSocket({
        auth: { token: 'tok' },
        connRemoteAddress: '10.0.0.10',
        headers: { 'x-forwarded-for': '203.0.113.20' },
      });

      await middleware(socket as unknown as Socket, vi.fn());

      expect(redis.eval).toHaveBeenCalledWith(
        expect.any(String),
        1,
        expect.stringContaining('10.0.0.10'),
        expect.any(String),
        '600000',
        'socket-1',
      );
      expect(redis.eval).not.toHaveBeenCalledWith(
        expect.any(String),
        1,
        expect.stringContaining('203.0.113.20'),
        expect.anything(),
      );
    });

    it('uses the first address that is not a trusted proxy', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      const middleware = createWsAuthMiddleware(auth, {
        redis,
        maxConcurrentPerIp: 50,
        trustedProxies: ['10.0.0.0/8'],
      });
      const socket = makeSocket({
        auth: { token: 'tok' },
        connRemoteAddress: '10.0.0.10',
        headers: { 'x-forwarded-for': '203.0.113.20, 10.0.0.5' },
      });

      await middleware(socket as unknown as Socket, vi.fn());

      expect(redis.eval).toHaveBeenCalledWith(
        expect.any(String),
        1,
        expect.stringContaining('203.0.113.20'),
        expect.any(String),
        '600000',
        'socket-1',
      );
    });

    it('uses the first entry when X-Forwarded-For arrives as an array of header values', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      const middleware = createWsAuthMiddleware(auth, {
        redis,
        maxConcurrentPerIp: 50,
        trustedProxies: ['10.0.0.10/32'],
      });
      const socket = makeSocket({
        auth: { token: 'tok' },
        connRemoteAddress: '10.0.0.10',
      });
      // Node normalizes repeated headers into an array; proxy-addr's underlying `forwarded` parser
      // only understands a single string, so this must be flattened before it is handed off.
      (socket.handshake.headers as Record<string, unknown>)['x-forwarded-for'] = [
        '203.0.113.20, 10.0.0.5',
      ];

      await middleware(socket as unknown as Socket, vi.fn());

      expect(redis.eval).toHaveBeenCalledWith(
        expect.any(String),
        1,
        expect.stringContaining('10.0.0.5'),
        expect.any(String),
        '600000',
        'socket-1',
      );
    });

    it('rejects the connection when the per-IP cap is exceeded', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(51);
      const middleware = createWsAuthMiddleware(auth, { redis, maxConcurrentPerIp: 50 });
      const socket = makeSocket({ auth: { token: 'tok' }, connRemoteAddress: '10.0.0.2' });
      const next = vi.fn();

      await middleware(socket as unknown as Socket, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('TOO_MANY_CONNECTIONS') }),
      );
      expect(redis.eval).toHaveBeenCalledTimes(2);
    });

    it('uses an atomic release handler on disconnect', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      const middleware = createWsAuthMiddleware(auth, { redis, maxConcurrentPerIp: 50 });
      const socket = makeSocket({ auth: { token: 'tok' }, connRemoteAddress: '10.0.0.3' });

      await middleware(socket as unknown as Socket, vi.fn());
      const disconnectHandler = vi
        .mocked(socket.on)
        .mock.calls.find(([event]) => event === 'disconnect')?.[1] as (() => void) | undefined;
      expect(disconnectHandler).toBeDefined();
      disconnectHandler?.();
      await vi.waitFor(() => expect(redis.eval).toHaveBeenCalledTimes(2));
    });

    it('releases the lease when the connection closes before the socket ever connected', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      const socket = makeSocket({ auth: { token: 'tok' }, connRemoteAddress: '10.0.0.5' });

      await createWsAuthMiddleware(auth, { redis })(socket as unknown as Socket, vi.fn());
      const closeHandler = vi
        .mocked(socket.conn.once)
        .mock.calls.find(([event]) => event === 'close')?.[1] as (() => void) | undefined;
      vi.mocked(redis.eval).mockClear();
      closeHandler?.();
      closeHandler?.();

      await vi.waitFor(() =>
        expect(redis.eval).toHaveBeenCalledExactlyOnceWith(
          expect.any(String),
          1,
          'ws:conn:10.0.0.5',
          'socket-1',
        ),
      );
    });

    it('releases the lease when the transport closed while the lease was acquired', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      const socket = makeSocket({ auth: { token: 'tok' }, connRemoteAddress: '10.0.0.6' });
      vi.mocked(redis.eval).mockImplementationOnce(async () => {
        socket.conn.readyState = 'closed';
        return 1;
      });

      await createWsAuthMiddleware(auth, { redis })(socket as unknown as Socket, vi.fn());

      await vi.waitFor(() =>
        expect(redis.eval).toHaveBeenLastCalledWith(
          expect.any(String),
          1,
          'ws:conn:10.0.0.6',
          'socket-1',
        ),
      );
    });

    it('renews the exact socket lease during session revalidation', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      const socket = makeSocket({ auth: { token: 'tok' }, connRemoteAddress: '10.0.0.4' });
      await createWsAuthMiddleware(auth, { redis })(socket as unknown as Socket, vi.fn());
      vi.mocked(redis.eval).mockClear();

      await renewWsConnectionLease(redis, socket as unknown as Socket);

      expect(redis.eval).toHaveBeenCalledWith(
        expect.any(String),
        1,
        'ws:conn:10.0.0.4',
        expect.any(String),
        '600000',
        'socket-1',
      );
    });

    it('does not bring back the lease of a socket that has disconnected', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      const socket = makeSocket({ auth: { token: 'tok' }, connRemoteAddress: '10.0.0.5' });
      await createWsAuthMiddleware(auth, { redis })(socket as unknown as Socket, vi.fn());
      const disconnectHandler = vi
        .mocked(socket.on)
        .mock.calls.find(([event]) => event === 'disconnect')?.[1] as (() => void) | undefined;
      disconnectHandler?.();
      await vi.waitFor(() => expect(redis.eval).toHaveBeenCalledTimes(2));
      vi.mocked(redis.eval).mockClear();

      await renewWsConnectionLease(redis, socket as unknown as Socket);

      expect(redis.eval).not.toHaveBeenCalled();
    });

    it('does not renew the lease of a socket that is no longer connected', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      const socket = makeSocket({ auth: { token: 'tok' }, connRemoteAddress: '10.0.0.6' });
      await createWsAuthMiddleware(auth, { redis })(socket as unknown as Socket, vi.fn());
      vi.mocked(redis.eval).mockClear();
      socket.connected = false;

      await renewWsConnectionLease(redis, socket as unknown as Socket);

      expect(redis.eval).not.toHaveBeenCalled();
    });

    it('releases a lease once, however many times release is asked for', async () => {
      const auth = makeAuth(VALID_SESSION);
      const redis = makeRedis(1);
      const socket = makeSocket({ auth: { token: 'tok' }, connRemoteAddress: '10.0.0.7' });
      await createWsAuthMiddleware(auth, { redis })(socket as unknown as Socket, vi.fn());
      vi.mocked(redis.eval).mockClear();

      await releaseWsConnectionLease(redis, socket as unknown as Socket);
      await releaseWsConnectionLease(redis, socket as unknown as Socket);

      expect(redis.eval).toHaveBeenCalledTimes(1);
      expect(redis.eval).toHaveBeenCalledWith(
        expect.any(String),
        1,
        'ws:conn:10.0.0.7',
        'socket-1',
      );
    });
  });
});

describe('revalidateWsSession', () => {
  it('refreshes role changes on an already-connected socket', async () => {
    const auth = makeAuth({
      ...VALID_SESSION,
      user: { ...VALID_SESSION.user, role: 'ADMIN' },
    });
    const socket = makeSocket({
      auth: { token: 'valid-token' },
      data: { user: { userId: 'u1', email: 'a@b.com', role: 'USER' } },
    });

    await revalidateWsSession(auth, socket as unknown as Socket);

    expect(socket.data['user']).toMatchObject({ userId: 'u1', role: 'ADMIN' });
  });

  it('rejects a socket after its session is revoked', async () => {
    const socket = makeSocket({ auth: { token: 'revoked-token' } });

    await expect(revalidateWsSession(makeAuth(null), socket as unknown as Socket)).rejects.toThrow(
      'Invalid session',
    );
  });
});

// Every global APP_GUARD (throttler included) bypasses the `ws` context, and the per-IP lease only
// bounds how many sockets exist — so this is the sole limit on how fast one authenticated socket
// can drive @SubscribeMessage handlers.
describe('applyWsMessageRateLimit', () => {
  type PacketMiddleware = (packet: unknown[], next: (err?: Error) => void) => void;

  function makeRateLimitedSocket() {
    let middleware: PacketMiddleware | undefined;
    const emit = vi.fn();
    const socket = {
      data: {},
      emit,
      use: (fn: PacketMiddleware) => {
        middleware = fn;
      },
    } as unknown as Socket;

    return {
      socket,
      emit,
      send: () => {
        let captured: Error | undefined;
        middleware?.(['ping'], (err) => {
          captured = err;
        });
        return captured;
      },
    };
  }

  it('passes frames through while inside the budget', () => {
    const { socket, send } = makeRateLimitedSocket();
    applyWsMessageRateLimit(socket, { max: 3, windowMs: 10_000 });

    expect(send()).toBeUndefined();
    expect(send()).toBeUndefined();
    expect(send()).toBeUndefined();
  });

  it('rejects the frame that exceeds the budget', () => {
    const { socket, send } = makeRateLimitedSocket();
    applyWsMessageRateLimit(socket, { max: 2, windowMs: 10_000 });

    send();
    send();

    expect(send()?.message).toMatch(/^TOO_MANY_MESSAGES:/);
  });

  it('tells the client one time per window that its frames are refused', () => {
    const { socket, send, emit } = makeRateLimitedSocket();
    applyWsMessageRateLimit(socket, { max: 1, windowMs: 10_000 });

    send();
    expect(emit).not.toHaveBeenCalled();
    send();
    send();

    expect(emit).toHaveBeenCalledExactlyOnceWith('exception', {
      status: 'error',
      message: expect.stringMatching(/^TOO_MANY_MESSAGES:/),
    });
  });

  it('does not disconnect the socket — a burst is usually a client retry loop', () => {
    const { socket, send } = makeRateLimitedSocket();
    const disconnect = vi.fn();
    (socket as unknown as { disconnect: unknown }).disconnect = disconnect;
    applyWsMessageRateLimit(socket, { max: 1, windowMs: 10_000 });

    send();
    send();

    expect(disconnect).not.toHaveBeenCalled();
  });

  it('starts a fresh window once the previous one elapses', () => {
    vi.useFakeTimers();
    try {
      const { socket, send } = makeRateLimitedSocket();
      applyWsMessageRateLimit(socket, { max: 1, windowMs: 1_000 });

      expect(send()).toBeUndefined();
      expect(send()).toBeDefined();

      vi.advanceTimersByTime(1_000);

      expect(send()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('budgets each socket independently', () => {
    const a = makeRateLimitedSocket();
    const b = makeRateLimitedSocket();
    applyWsMessageRateLimit(a.socket, { max: 1, windowMs: 10_000 });
    applyWsMessageRateLimit(b.socket, { max: 1, windowMs: 10_000 });

    a.send();
    expect(a.send()).toBeDefined();
    expect(b.send()).toBeUndefined();
  });
});
