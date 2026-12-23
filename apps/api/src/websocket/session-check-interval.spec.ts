import type { ConfigService } from '@nestjs/config';
import type { Server, Socket } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import { NotificationGateway } from './notification.gateway';

vi.mock('ioredis', () => ({
  default: class {
    on() {
      return this;
    }
    duplicate() {
      return this;
    }
    eval() {
      return Promise.resolve(1);
    }
    quit() {
      return Promise.resolve();
    }
  },
}));
vi.mock('@socket.io/redis-adapter', () => ({ createAdapter: () => undefined }));

const INTERVAL_MS = 60_000;
const SESSION_READ_MS = 100;
const ALMOST_ONE = 0.9995;
const SETTINGS: Record<string, unknown> = {
  WS_SESSION_REVALIDATE_MS: INTERVAL_MS,
  WS_SESSION_REVALIDATE_CONCURRENCY: 20,
  WS_CONNECTION_LIMIT_PER_IP: 50,
  TRUST_PROXY_CIDRS: [],
};

function socketWith(token: string): Socket {
  return {
    id: token,
    handshake: { headers: {}, auth: { token } },
    data: { user: { userId: token } },
    connected: true,
    use: vi.fn(),
    join: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
  } as unknown as Socket;
}

describe('the time between two session checks of one socket', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('is at most the interval of the configuration', async () => {
    const checks = new Map<string, number[]>([
      ['early', [Date.now()]],
      ['late', [Date.now()]],
    ]);
    const getSession = async ({ headers }: { headers: Headers }) => {
      const token = headers.get('authorization')?.slice('Bearer '.length) ?? '';
      checks.get(token)?.push(Date.now());
      await new Promise((resolve) => setTimeout(resolve, SESSION_READ_MS));
      return {
        user: { id: token, email: 'a@example.com', role: 'USER', status: 'ACTIVE' },
        session: { id: token },
      };
    };
    const random = vi.spyOn(Math, 'random').mockReturnValue(ALMOST_ONE);
    random.mockReturnValueOnce(0);
    const gateway = new NotificationGateway(
      { get: (key: string) => SETTINGS[key] } as unknown as ConfigService<never, true>,
      { api: { getSession } } as unknown as BetterAuthInstance,
    );
    const sockets = [...checks.keys()].map(socketWith);
    const server = {
      adapter: vi.fn(),
      use: vi.fn(),
      sockets: { sockets: new Map(sockets.map((socket) => [socket.id, socket])) },
    } as unknown as Server;
    gateway.server = server;
    gateway.afterInit(server);
    for (const socket of sockets) await gateway.handleConnection(socket);

    await vi.advanceTimersByTimeAsync(10 * INTERVAL_MS);
    const stopped = gateway.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(SESSION_READ_MS);
    await stopped;

    for (const times of checks.values()) {
      const gaps = times.slice(1).map((time, index) => time - (times[index] ?? 0));
      expect(gaps.length).toBeGreaterThanOrEqual(10);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(INTERVAL_MS);
    }
  });
});
