import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestAppContext } from './test-app';
import { signUp } from './security/security-helpers';

const NAMESPACE_CONNECT = '40';
const NAMESPACE_DISCONNECT = '41';
const CLOSED_WITHIN_MS = 2_000;

describe('WebSocket transport', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
    await ctx.app.listen(0, '127.0.0.1');
  }, 60_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
  });

  it('refuses long polling, which needs sticky sessions between replicas', async () => {
    const { cookie } = await signUp(ctx, 'polling');

    await request(ctx.app.getHttpServer())
      .get('/ws/')
      .query({ EIO: '4', transport: 'polling' })
      .set('Cookie', cookie)
      .expect(400);
  });

  it('closes the connection of a client that leaves the namespace', async () => {
    const { cookie } = await signUp(ctx, 'leaver');
    const { port } = ctx.app.getHttpServer().address() as AddressInfo;
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/?EIO=4&transport=websocket`, {
      headers: { cookie },
    });
    const closed = new Promise<boolean>((resolve) => {
      socket.addEventListener('close', () => resolve(true));
    });
    socket.addEventListener('message', ({ data }) => {
      const packet = String(data);
      if (packet.startsWith('0')) socket.send(NAMESPACE_CONNECT);
      if (packet.startsWith(NAMESPACE_CONNECT)) socket.send(NAMESPACE_DISCONNECT);
    });

    const timedOut = new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), CLOSED_WITHIN_MS);
    });
    expect(await Promise.race([closed, timedOut])).toBe(true);
    socket.close();
  });
});
