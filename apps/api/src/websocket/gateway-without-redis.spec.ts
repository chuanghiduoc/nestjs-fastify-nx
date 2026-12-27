import { createServer } from 'node:http';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import type { ConfigService } from '@nestjs/config';
import { Server as SocketIoServer } from 'socket.io';
import { afterEach, describe, expect, it } from 'vitest';
import type { BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import { NotificationGateway } from './notification.gateway';

const RETRIES_OF_ONE_COMMAND_MS = 45_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function portWithoutListener(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('gateway that starts while Redis does not accept connections', () => {
  const rejections: string[] = [];
  const recordRejection = (reason: unknown) => {
    rejections.push(reason instanceof Error ? reason.message : String(reason));
  };
  let others: ((reason: unknown, promise: Promise<unknown>) => void)[] = [];

  afterEach(() => {
    process.off('unhandledRejection', recordRejection);
    others.forEach((listener) => process.on('unhandledRejection', listener));
  });

  it('causes no unhandled promise rejection', async () => {
    others = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', recordRejection);
    const settings: Record<string, unknown> = {
      REDIS_CACHE_HOST: '127.0.0.1',
      REDIS_CACHE_PORT: await portWithoutListener(),
      REDIS_PUBSUB_DB: 2,
      WS_CONNECTION_LIMIT_PER_IP: 50,
      WS_SESSION_REVALIDATE_MS: 60_000,
      WS_SESSION_REVALIDATE_CONCURRENCY: 20,
      WS_MESSAGE_RATE_LIMIT_MAX: 60,
      WS_MESSAGE_RATE_LIMIT_WINDOW_MS: 10_000,
      TRUST_PROXY_CIDRS: [],
    };
    const gateway = new NotificationGateway(
      { get: (key: string) => settings[key] } as unknown as ConfigService<never, true>,
      {} as BetterAuthInstance,
    );
    const server = new SocketIoServer(createServer());
    gateway.server = server;
    gateway.afterInit(server);

    await sleep(RETRIES_OF_ONE_COMMAND_MS);
    const whileRedisWasDown = [...rejections];
    await gateway.onApplicationShutdown();
    await sleep(50);

    expect(whileRedisWasDown).toEqual([]);
  }, 90_000);
});
