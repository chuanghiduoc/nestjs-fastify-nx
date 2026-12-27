import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { OutboxRelayService } from './outbox-relay.service';
import type { EventBusService } from './event-bus.service';

const STATEMENT_TIMEOUT_MS = 1_000;
const RECOVERY_LIMIT_MS = 30_000;

describe('OutboxRelayService on a connection that stops answering', () => {
  let database: TestDatabase;
  let proxy: Server;
  let prisma: PrismaService;
  let swallowNextClaim = false;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const target = new URL(database.url);
    proxy = createServer((client) => {
      let silent = false;
      sockets.push(client);
      const upstream = connect(Number(target.port), target.hostname);
      client.on('error', () => undefined).on('close', () => upstream.destroy());
      upstream.on('error', () => undefined).on('close', () => silent || client.destroy());
      client.on('data', (chunk) => {
        if (swallowNextClaim && chunk.includes('SKIP LOCKED')) {
          silent = true;
          swallowNextClaim = false;
        }
        if (!silent) upstream.write(chunk);
      });
      upstream.on('data', (chunk) => silent || client.write(chunk));
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const url = new URL(database.url);
    url.hostname = '127.0.0.1';
    url.port = String((proxy.address() as AddressInfo).port);
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('DATABASE_STATEMENT_TIMEOUT_MS', String(STATEMENT_TIMEOUT_MS));
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    proxy?.close();
    for (const socket of sockets) socket.destroy();
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  it('gives up on the silent claim and delivers the event through a new connection', async () => {
    const bus = { publish: vi.fn().mockResolvedValue(undefined) } as unknown as EventBusService;
    const relay = new OutboxRelayService(prisma, bus);
    await prisma.db.orm.public.User.create({ name: 'A', email: 'a@example.com' });

    swallowNextClaim = true;
    await vi.waitFor(
      async () => {
        await relay.tick().catch(() => undefined);
        expect(bus.publish).toHaveBeenCalledTimes(1);
      },
      { timeout: RECOVERY_LIMIT_MS, interval: 100 },
    );
  }, 60_000);
});
