import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Logger, Inject } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { Server, Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import { ConfigService } from '@nestjs/config';
import { BETTER_AUTH_INSTANCE } from '@nestjs-fastify-nx/infra/auth';
import type { BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import { closeQuietly } from '@nestjs-fastify-nx/infra/redis';
import { redisReconnectStrategy } from '@nestjs-fastify-nx/shared';
import {
  applyWsMessageRateLimit,
  createWsAuthMiddleware,
  isSessionRefusal,
  releaseWsConnectionLease,
  renewWsConnectionLease,
  revalidateWsSession,
  wsData,
  type WsRateLimitOptions,
} from './ws-auth.adapter';
import { BoundedConcurrencyLimiter } from './bounded-concurrency';
import { DEV_ALLOWED_ORIGINS } from '../common/http/cors-origins';
import { createApiRedis } from '../common/redis/api-redis.factory';
import type { EnvConfig } from '../config/env.validation';

type WsRedisEnv = Pick<
  EnvConfig,
  | 'REDIS_CACHE_HOST'
  | 'REDIS_CACHE_PORT'
  | 'REDIS_CACHE_PASSWORD'
  | 'REDIS_PUBSUB_DB'
  | 'WS_CONNECTION_LIMIT_PER_IP'
  | 'WS_SESSION_REVALIDATE_MS'
  | 'WS_SESSION_REVALIDATE_CONCURRENCY'
  | 'WS_MESSAGE_RATE_LIMIT_MAX'
  | 'WS_MESSAGE_RATE_LIMIT_WINDOW_MS'
  | 'TRUST_PROXY_CIDRS'
  | 'THROTTLER_ENABLED'
  | 'THROTTLER_LIMIT'
  | 'THROTTLER_TTL'
>;

const MAX_FAILED_SESSION_READS = 5;
const CONNECT_TIMEOUT_MS = 10_000;
const MILLISECONDS_PER_SECOND = 1000;
const TICKS_PER_INTERVAL = 10;
const EARLIEST_CHECK = 0.5;
const CHECK_SPREAD = 0.4;

// Empty allowlist in production rejects all cross-origin upgrades — never use origin: true with credentials.
const wsCorsOrigin: (
  origin: string | undefined,
  cb: (err: Error | null, allow?: boolean) => void,
) => void = (origin, cb) => {
  // Resolve per handshake because ConfigModule may load `.env` after this module is imported.
  const wsOrigins = (process.env['CORS_ORIGINS'] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const isProd = process.env['NODE_ENV'] === 'production';
  if (!origin) return cb(null, true); // same-origin / non-browser
  if (wsOrigins.length > 0) return cb(null, wsOrigins.includes(origin));
  return cb(null, !isProd && DEV_ALLOWED_ORIGINS.includes(origin));
};

@WebSocketGateway({
  cors: { origin: wsCorsOrigin, credentials: true },
  allowRequest: (
    req: IncomingMessage,
    callback: (error: string | null, allowed: boolean) => void,
  ) =>
    wsCorsOrigin(req.headers.origin, (error, allowed) =>
      callback(error?.message ?? null, !error && allowed === true),
    ),
  path: '/ws',
  transports: ['websocket'],
  connectTimeout: CONNECT_TIMEOUT_MS,
})
export class NotificationGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnApplicationShutdown
{
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(NotificationGateway.name);

  private pubClient!: Redis;
  private subClient!: Redis;
  private rateLimitClient!: Redis;
  private revalidationTimer?: NodeJS.Timeout;
  private revalidationInFlight?: Promise<void>;
  private revalidateIntervalMs = 0;
  private revalidateConcurrency = 1;
  private stopping = false;
  private messageRateLimit!: WsRateLimitOptions;

  constructor(
    private readonly config: ConfigService<WsRedisEnv, true>,
    @Inject(BETTER_AUTH_INSTANCE) private readonly auth: BetterAuthInstance,
  ) {}

  afterInit(server: Server): void {
    const host = this.config.get('REDIS_CACHE_HOST', { infer: true });
    const port = this.config.get('REDIS_CACHE_PORT', { infer: true });
    const db = this.config.get('REDIS_PUBSUB_DB', { infer: true });
    const password = this.config.get('REDIS_CACHE_PASSWORD', { infer: true });

    const connection = { host, port, password, db, retryStrategy: redisReconnectStrategy };
    this.pubClient = new Redis({ ...connection, maxRetriesPerRequest: null });
    this.subClient = this.pubClient.duplicate();

    this.rateLimitClient = createApiRedis({ host, port, password }, db);

    this.pubClient.on('error', (err: Error) =>
      this.logger.error({ err }, 'Socket.io Redis pub error'),
    );
    this.subClient.on('error', (err: Error) =>
      this.logger.error({ err }, 'Socket.io Redis sub error'),
    );
    this.rateLimitClient.on('error', (err: Error) =>
      this.logger.warn({ err }, 'Socket.io Redis rate-limit error (fail-open)'),
    );

    server.adapter(createAdapter(this.pubClient, this.subClient));
    const wsAuthMiddleware = createWsAuthMiddleware(this.auth, {
      redis: this.rateLimitClient,
      maxConcurrentPerIp: this.config.get('WS_CONNECTION_LIMIT_PER_IP', { infer: true }),
      trustedProxies: this.config.get('TRUST_PROXY_CIDRS', { infer: true }),
      handshakeLimit: this.handshakeLimit(),
      onHandshakeLimitReached: (network) =>
        this.logger.warn({ network }, 'WebSocket handshakes refused: per-IP limit reached'),
      onSessionError: (err) =>
        this.logger.error({ err }, 'WebSocket handshake session validation failed'),
    });
    server.use((socket, next) => void wsAuthMiddleware(socket, next));

    this.messageRateLimit = {
      max: this.config.get('WS_MESSAGE_RATE_LIMIT_MAX', { infer: true }),
      windowMs: this.config.get('WS_MESSAGE_RATE_LIMIT_WINDOW_MS', { infer: true }),
    };

    const revalidateMs = this.config.get('WS_SESSION_REVALIDATE_MS', { infer: true });
    this.revalidateIntervalMs = revalidateMs;
    this.revalidateConcurrency = this.config.get('WS_SESSION_REVALIDATE_CONCURRENCY', {
      infer: true,
    });
    this.revalidationTimer = setInterval(() => {
      if (this.revalidationInFlight) return;
      this.revalidationInFlight = this.revalidateConnectedSockets().finally(() => {
        this.revalidationInFlight = undefined;
      });
    }, revalidateMs / TICKS_PER_INTERVAL);
    this.revalidationTimer.unref();

    this.logger.log('NotificationGateway initialized with Redis adapter');
  }

  private handshakeLimit(): WsRateLimitOptions | undefined {
    if (!this.config.get('THROTTLER_ENABLED', { infer: true })) return undefined;
    return {
      max: Math.max(
        this.config.get('THROTTLER_LIMIT', { infer: true }),
        this.config.get('WS_CONNECTION_LIMIT_PER_IP', { infer: true }),
      ),
      windowMs: this.config.get('THROTTLER_TTL', { infer: true }) * MILLISECONDS_PER_SECOND,
    };
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.revalidationTimer) clearInterval(this.revalidationTimer);
    this.stopping = true;
    await this.revalidationInFlight;
    // Release each connected socket's per-IP lease before closing the Redis client — otherwise a
    // rolling deploy leaves the leases dangling until WS_CONN_TTL_MS and NAT'd users reconnecting to
    // the new pod get wrongly rejected as over-limit. Best-effort; a failure just falls back to TTL.
    if (this.rateLimitClient && this.server) {
      const sockets = [...this.server.sockets.sockets.values()];
      await Promise.allSettled(
        sockets.map((socket) => releaseWsConnectionLease(this.rateLimitClient, socket)),
      );
    }
    // Guard the optional chaining — shutdown can fire before afterInit() ran.
    const closes: Promise<unknown>[] = [];
    if (this.pubClient) closes.push(closeQuietly(this.pubClient));
    if (this.subClient) closes.push(closeQuietly(this.subClient));
    if (this.rateLimitClient) closes.push(closeQuietly(this.rateLimitClient));
    await Promise.allSettled(closes);
  }

  private async revalidateConnectedSockets(): Promise<void> {
    const now = Date.now();
    const due = [...this.server.sockets.sockets.values()].filter(
      (socket) => (wsData(socket).nextSessionCheckAt ?? 0) <= now,
    );
    const limiter = new BoundedConcurrencyLimiter(this.revalidateConcurrency);
    await Promise.allSettled(
      due.map((socket) =>
        limiter.run(async () => {
          if (this.stopping) return;
          this.scheduleSessionCheck(socket);
          await this.revalidateSocket(socket);
        }),
      ),
    );
  }

  private scheduleSessionCheck(socket: Socket): void {
    const share = EARLIEST_CHECK + Math.random() * CHECK_SPREAD;
    wsData(socket).nextSessionCheckAt = Date.now() + share * this.revalidateIntervalMs;
  }

  private async revalidateSocket(socket: Socket): Promise<void> {
    if (!(await this.mayStayConnected(socket))) {
      socket.disconnect(true);
      return;
    }
    await renewWsConnectionLease(this.rateLimitClient, socket).catch((err: unknown) => {
      this.logger.warn({ err, socketId: socket.id }, 'WebSocket connection lease renewal failed');
    });
  }

  private async mayStayConnected(socket: Socket): Promise<boolean> {
    const data = wsData(socket);
    try {
      await revalidateWsSession(this.auth, socket);
      return true;
    } catch (err) {
      const context = { err, userId: data.user?.userId, socketId: socket.id };
      if (isSessionRefusal(err)) {
        this.logger.warn(context, 'Disconnecting revoked WebSocket');
        return false;
      }
      const failedReads = (data.failedSessionReads ?? 0) + 1;
      data.failedSessionReads = failedReads;
      const unreadMs = Date.now() - (data.sessionReadAt ?? 0);
      const longestUnreadMs = MAX_FAILED_SESSION_READS * this.revalidateIntervalMs;
      if (failedReads >= MAX_FAILED_SESSION_READS || unreadMs >= longestUnreadMs) {
        this.logger.error(
          { ...context, failedReads, unreadMs },
          'Disconnecting WebSocket: its session cannot be read',
        );
        return false;
      }
      this.logger.warn({ ...context, failedReads }, 'WebSocket session read failed; will retry');
      return true;
    }
  }

  async handleConnection(socket: Socket): Promise<void> {
    const user = wsData(socket).user;
    if (!user) {
      socket.disconnect(true);
      return;
    }

    this.scheduleSessionCheck(socket);
    // Attach before joining any room so the very first frame is already budgeted.
    applyWsMessageRateLimit(socket, this.messageRateLimit);

    try {
      await socket.join(`user:${user.userId}`);
    } catch (err) {
      this.logger.error(
        { err, userId: user.userId, socketId: socket.id },
        'Failed to join user room',
      );
      socket.disconnect(true);
      return;
    }
    this.logger.log(`Client connected: userId=${user.userId} socketId=${socket.id}`);
  }

  handleDisconnect(socket: Socket): void {
    const user = wsData(socket).user;
    this.logger.log(
      `Client disconnected: userId=${user?.userId ?? 'unknown'} socketId=${socket.id}`,
    );
    socket.conn.close();
  }

  @SubscribeMessage('ping')
  handlePing(
    @MessageBody() _data: unknown,
    @ConnectedSocket() socket: Socket,
  ): { event: string; data: string } {
    const user = wsData(socket).user;
    this.logger.debug(`Ping from userId=${user?.userId}`);
    return { event: 'pong', data: 'pong' };
  }
}
