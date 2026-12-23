import { connect, type AddressInfo, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareMultipartUploads } from './prepare-multipart-upload';

const PNG = Buffer.from('89504e470d0a1a0a00', 'hex');
const HEAD =
  '--b\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n';

describe('upload slots', () => {
  let server: FastifyInstance;
  let port: number;
  let started: number;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    vi.stubEnv('UPLOAD_MAX_CONCURRENT_REQUESTS', '4');
    vi.stubEnv('UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER', '2');
    vi.stubEnv('UPLOAD_STALL_WINDOW_MS', '1000');
    started = 0;
    server = Fastify();
    await server.register(multipart);
    server.setErrorHandler((error: unknown, _request, reply) => {
      const status = (error as { getStatus?: () => number }).getStatus?.() ?? 500;
      void reply.status(status).send({ status });
    });
    server.addHook('preHandler', async (request) => {
      Object.assign(request, { user: { userId: request.headers['x-user'] } });
    });
    server.post('/', async (request, reply) => {
      const uploads = prepareMultipartUploads(request, reply);
      started += 1;
      return (await uploads).length;
    });
    await server.listen({ port: 0, host: '127.0.0.1' });
    port = (server.server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    vi.unstubAllEnvs();
    await server.close();
  });

  function startThenStall(user: string): void {
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => undefined);
    socket.write(
      `POST / HTTP/1.1\r\nHost: x\r\nX-User: ${user}\r\nContent-Type: multipart/form-data; boundary=b\r\nContent-Length: 5000000\r\n\r\n${HEAD}x`,
    );
    sockets.push(socket);
  }

  const upload = (user: string) =>
    server.inject({
      method: 'POST',
      url: '/',
      headers: { 'content-type': 'multipart/form-data; boundary=b', 'x-user': user },
      payload: Buffer.concat([Buffer.from(HEAD), PNG, Buffer.from('\r\n--b--\r\n')]),
    });

  it('returns to other accounts once the clients that hold them stop sending', async () => {
    for (const user of ['mallory', 'mallory', 'trudy', 'trudy']) startThenStall(user);
    await vi.waitFor(() => expect(started).toBe(4));
    expect((await upload('alice')).statusCode).toBe(429);

    await vi.waitFor(async () => expect((await upload('alice')).statusCode).toBe(200), 5_000);
  });

  it('keeps an upload that makes progress', async () => {
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => undefined);
    sockets.push(socket);
    const chunk = Buffer.alloc(80 * 1024, 0x41);
    const total = Buffer.byteLength(HEAD) + PNG.length + chunk.length * 6 + 9;
    const answer = new Promise<string>((resolve) =>
      socket.once('data', (d) => resolve(d.toString('latin1').split('\r\n')[0])),
    );
    socket.write(
      `POST / HTTP/1.1\r\nHost: x\r\nX-User: alice\r\nContent-Type: multipart/form-data; boundary=b\r\nContent-Length: ${total}\r\n\r\n${HEAD}`,
    );
    socket.write(PNG);
    for (let i = 0; i < 6; i += 1) {
      socket.write(chunk);
      await sleep(300);
    }
    socket.write('\r\n--b--\r\n');
    expect(await answer).toBe('HTTP/1.1 200 OK');
  });
});
