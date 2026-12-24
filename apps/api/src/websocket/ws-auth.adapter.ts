import type { IncomingMessage } from 'node:http';
import type { Socket } from 'socket.io';
import { isAPIError } from 'better-auth/api';
import { fromNodeHeaders } from 'better-auth/node';
import proxyaddr from 'proxy-addr';
import type { BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import { USER_STATUS } from '@nestjs-fastify-nx/shared';
import type Redis from 'ioredis';
import { clientNetworkKey } from '../common/auth-http/client-network';
import { extractBearerToken } from '../common/http/bearer-token';
import { RedisThrottlerStorage } from '../common/throttler/redis-throttler.storage';

const WS_CONN_KEY_PREFIX = 'ws:conn:';
const WS_CONN_TTL_MS = 600_000;
const HANDSHAKE_LIMITER = 'ws-handshake';
const UNTIL_THE_WINDOW_ENDS = 0;

const ACQUIRE_CONNECTION_SCRIPT = `
redis.call('zremrangebyscore', KEYS[1], '-inf', ARGV[1])
redis.call('zadd', KEYS[1], ARGV[1] + ARGV[2], ARGV[3])
redis.call('pexpire', KEYS[1], ARGV[2])
return redis.call('zcard', KEYS[1])`;

const RELEASE_CONNECTION_SCRIPT = `
redis.call('zrem', KEYS[1], ARGV[1])
if redis.call('zcard', KEYS[1]) == 0 then
  redis.call('del', KEYS[1])
end
return 1`;

interface WsConnectionLease {
  key: string;
  member: string;
}

// Fixed window, per socket, in memory: a socket lives on exactly one process for its whole lifetime,
// so a shared Redis counter would add a round-trip per frame to enforce a bound that is already
// local. The per-IP connection lease (Redis) is what stops a client spreading load across replicas.
interface WsMessageBudget {
  windowStartedAt: number;
  count: number;
}

// socket.io types `socket.data` as `any`; this is the shape this app stores on it.
export interface WsSocketData {
  user?: { userId: string; email: string; role: string };
  connectionLease?: WsConnectionLease;
  messageBudget?: WsMessageBudget;
  sessionReadAt?: number;
  failedSessionReads?: number;
  nextSessionCheckAt?: number;
}

const WS_EXCEPTION_EVENT = 'exception';

export interface WsRateLimitOptions {
  readonly max: number;
  readonly windowMs: number;
}

/**
 * Caps inbound frames per socket.
 *
 * Every global APP_GUARD — GqlThrottlerGuard included — returns early on the `ws` context because
 * the base ThrottlerGuard would read the socket as an HTTP req/res. That leaves @SubscribeMessage
 * handlers with no rate limit at all: WS_CONNECTION_LIMIT_PER_IP bounds how many sockets exist, not
 * how fast an already-authenticated one can talk. This closes that gap.
 *
 * Over-budget frames are rejected with an error to the client rather than a disconnect — a burst is
 * usually a buggy client retry loop, and dropping the session would turn it into a reconnect storm.
 */
export function applyWsMessageRateLimit(socket: Socket, options: WsRateLimitOptions): void {
  socket.use((_packet, next) => {
    const data = wsData(socket);
    const now = Date.now();
    const budget = data.messageBudget;

    if (!budget || now - budget.windowStartedAt >= options.windowMs) {
      data.messageBudget = { windowStartedAt: now, count: 1 };
      next();
      return;
    }

    budget.count++;
    if (budget.count > options.max) {
      const retryAfterMs = options.windowMs - (now - budget.windowStartedAt);
      const message = `TOO_MANY_MESSAGES: message rate limit exceeded (${options.max} per ${options.windowMs}ms); retry in ${Math.ceil(retryAfterMs / 1000)}s`;
      if (budget.count === options.max + 1) {
        socket.emit(WS_EXCEPTION_EVENT, { status: 'error', message });
      }
      next(new Error(message));
      return;
    }

    next();
  });
}

export function wsData(socket: Socket): WsSocketData {
  return socket.data as WsSocketData;
}

// Browser SPAs forward the Cookie header directly; non-browser clients pass auth.token, forwarded
// as an Authorization: Bearer header for the Better Auth bearer plugin to validate.
// Redis sorted-set leases cap sockets per IP without leaking counts after process crashes.
export interface WsAuthOptions {
  redis?: Redis;
  maxConcurrentPerIp?: number;
  trustedProxies?: readonly string[];
  handshakeLimit?: WsRateLimitOptions;
  onSessionError?: (error: unknown) => void;
  onHandshakeLimitReached?: (network: string) => void;
}

class WsPublicError extends Error {}

const FIRST_SERVER_ERROR_STATUS = 500;

export function isSessionRefusal(error: unknown): boolean {
  if (error instanceof WsPublicError) return true;
  return isAPIError(error) && error.statusCode < FIRST_SERVER_ERROR_STATUS;
}

function handshakeToken(socket: Socket): string | undefined {
  const token: unknown = socket.handshake.auth['token'];
  return typeof token === 'string' ? token : undefined;
}

export async function revalidateWsSession(auth: BetterAuthInstance, socket: Socket): Promise<void> {
  const cookieHeader = socket.handshake.headers['cookie'];
  const bearerToken =
    handshakeToken(socket) || extractBearerToken(socket.handshake.headers['authorization']);

  const headers: Record<string, string> = {};
  if (cookieHeader) headers['cookie'] = cookieHeader;
  // Non-browser clients pass the session token via auth.token / Authorization. Hand it to the
  // bearer plugin as-is — it verifies the signature and maps it to the correctly-named session
  // cookie (incl. __Secure- under useSecureCookies), which a synthetic cookie can't do reliably.
  if (bearerToken) headers['authorization'] = `Bearer ${bearerToken}`;

  if (Object.keys(headers).length === 0) {
    throw new WsPublicError('UNAUTHORIZED: No session credentials provided');
  }

  const session = await auth.api.getSession({
    query: { disableCookieCache: true, disableRefresh: true },
    headers: fromNodeHeaders(headers),
  });

  if (!session?.user || !session.session) {
    throw new WsPublicError('UNAUTHORIZED: Invalid session');
  }

  const expiresAt = session.session.expiresAt;
  if (expiresAt && new Date(expiresAt).getTime() < Date.now()) {
    throw new WsPublicError('UNAUTHORIZED: Session expired');
  }

  const user = session.user;
  if (user.status !== USER_STATUS.ACTIVE) {
    throw new WsPublicError('UNAUTHORIZED: Account not active');
  }

  Object.assign(wsData(socket), {
    user: { userId: user.id, email: user.email, role: user.role },
    sessionReadAt: Date.now(),
    failedSessionReads: 0,
  } satisfies WsSocketData);
}

export async function renewWsConnectionLease(redis: Redis, socket: Socket): Promise<void> {
  const lease = wsData(socket).connectionLease;
  if (!lease || !socket.connected) return;
  await redis.eval(
    ACQUIRE_CONNECTION_SCRIPT,
    1,
    lease.key,
    String(Date.now()),
    String(WS_CONN_TTL_MS),
    lease.member,
  );
}

// Frees the per-IP concurrency lease for a socket. Used both on normal disconnect and on graceful
// shutdown — otherwise a rolling deploy leaves leases dangling until WS_CONN_TTL_MS, wrongly rejecting
// NAT'd users who reconnect to the new pod.
export async function releaseWsConnectionLease(redis: Redis, socket: Socket): Promise<void> {
  const lease = wsData(socket).connectionLease;
  if (!lease) return;
  wsData(socket).connectionLease = undefined;
  await redis.eval(RELEASE_CONNECTION_SCRIPT, 1, lease.key, lease.member);
}

async function holdConnectionLease(
  redis: Redis,
  socket: Socket,
  ip: string,
  maxConcurrentPerIp: number,
): Promise<boolean> {
  const key = `${WS_CONN_KEY_PREFIX}${clientNetworkKey(ip)}`;
  try {
    const count = Number(
      await redis.eval(
        ACQUIRE_CONNECTION_SCRIPT,
        1,
        key,
        String(Date.now()),
        String(WS_CONN_TTL_MS),
        socket.id,
      ),
    );
    if (count > maxConcurrentPerIp) {
      await redis.eval(RELEASE_CONNECTION_SCRIPT, 1, key, socket.id);
      return false;
    }
    wsData(socket).connectionLease = { key, member: socket.id };
    const release = () => {
      void releaseWsConnectionLease(redis, socket).catch(() => undefined);
    };
    socket.on('disconnect', release);
    socket.conn.once('close', release);
    if (socket.conn.readyState === 'closed') release();
  } catch {
    // Fail open on Redis errors — session auth already passed; IP cap is secondary defence.
  }
  return true;
}

function createHandshakeCounter({ redis, handshakeLimit, onHandshakeLimitReached }: WsAuthOptions) {
  if (!redis || !handshakeLimit) return () => Promise.resolve(true);
  const { max, windowMs } = handshakeLimit;
  const storage = new RedisThrottlerStorage(redis);

  return async (ip: string | undefined): Promise<boolean> => {
    if (!ip) return true;
    const network = clientNetworkKey(ip);
    try {
      const { totalHits, isBlocked } = await storage.increment(
        network,
        windowMs,
        max,
        UNTIL_THE_WINDOW_ENDS,
        HANDSHAKE_LIMITER,
      );
      if (totalHits === max + 1) onHandshakeLimitReached?.(network);
      return !isBlocked;
    } catch {
      return true;
    }
  };
}

export function createWsAuthMiddleware(auth: BetterAuthInstance, options: WsAuthOptions = {}) {
  const { redis, maxConcurrentPerIp = 50, trustedProxies = [], onSessionError } = options;
  const mayAttemptHandshake = createHandshakeCounter(options);
  const isTrustedProxy =
    trustedProxies.length > 0 ? proxyaddr.compile([...trustedProxies]) : undefined;

  return async (socket: Socket, next: (err?: Error) => void): Promise<void> => {
    try {
      const ip = resolveClientIp(socket, isTrustedProxy);
      if (!(await mayAttemptHandshake(ip))) {
        return next(new Error('TOO_MANY_HANDSHAKES: Per-IP handshake limit exceeded'));
      }

      await revalidateWsSession(auth, socket);

      if (redis && ip && !(await holdConnectionLease(redis, socket, ip, maxConcurrentPerIp))) {
        return next(new Error('TOO_MANY_CONNECTIONS: Per-IP limit exceeded'));
      }

      next();
    } catch (err) {
      if (err instanceof WsPublicError) {
        next(err);
        return;
      }
      // Adapter/DB errors are not authentication facts. Keep the real cause server-side and expose
      // only a fixed denial; the Socket.IO handshake bypasses every HTTP/GraphQL exception filter.
      onSessionError?.(err);
      const reason = isSessionRefusal(err) ? 'UNAUTHORIZED' : 'SERVICE_UNAVAILABLE';
      next(new WsPublicError(`${reason}: Session validation failed`));
    }
  };
}

// Mirrors Fastify's `trustProxy` allow-list model via `proxy-addr` (the same package Fastify uses
// internally): walk in from the TCP peer and return the first address that is not a trusted proxy.
// With an empty allow-list, forwarded headers are never trusted.
function resolveClientIp(
  socket: Socket,
  isTrustedProxy: ReturnType<typeof proxyaddr.compile> | undefined,
): string | undefined {
  const direct = socket.conn.remoteAddress;
  if (!direct || !isTrustedProxy) return direct;

  const forwardedFor = socket.handshake.headers['x-forwarded-for'];
  const reqLike = {
    headers: {
      ...socket.handshake.headers,
      // Node joins duplicate x-forwarded-for headers into one comma string; the array branch is
      // defensive — join it (not [0]) so every hop is preserved for proxy-addr to parse.
      'x-forwarded-for': Array.isArray(forwardedFor) ? forwardedFor.join(', ') : forwardedFor,
    },
    socket: { remoteAddress: direct },
    connection: { remoteAddress: direct },
  } as unknown as IncomingMessage;

  return proxyaddr(reqLike, isTrustedProxy);
}
