import { connect, type AddressInfo, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareMultipartUploads } from './prepare-multipart-upload';

const KIB = 1024;
const MIB = 1024 * KIB;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const END = Buffer.from('--b--\r\n');

setFlagsFromString('--expose_gc');
const collectGarbage = runInNewContext('gc') as () => void;

function retainedBytes(): number {
  collectGarbage();
  const { heapUsed, external } = process.memoryUsage();
  return heapUsed + external;
}

function textField(bytes: number): Buffer {
  return Buffer.concat([
    Buffer.from('--b\r\nContent-Disposition: form-data; name="note"\r\n\r\n'),
    Buffer.alloc(bytes, 'a'),
    Buffer.from('\r\n'),
  ]);
}

function filePart(contentType: string, bytes: number): Buffer {
  return Buffer.concat([
    Buffer.from(
      `--b\r\nContent-Disposition: form-data; name="file"; filename="a"\r\nContent-Type: ${contentType}\r\n\r\n`,
    ),
    PNG_SIGNATURE,
    Buffer.alloc(bytes, 'a'),
    Buffer.from('\r\n'),
  ]);
}

const FIELD = textField(MIB);

describe('a refused multipart upload', () => {
  let server: FastifyInstance;
  let client: Socket;

  async function send(parts: readonly Buffer[], unsentBytes = 0): Promise<string> {
    const { port } = server.server.address() as AddressInfo;
    const contentLength = parts.reduce((total, { length }) => total + length, unsentBytes);
    client = connect(port, '127.0.0.1');
    client.on('error', () => undefined);
    const statusLine = new Promise<string>((resolve) =>
      client.once('data', (chunk: Buffer) => resolve(chunk.toString('latin1').split('\r\n')[0])),
    );
    client.write(
      `POST / HTTP/1.1\r\nHost: x\r\nContent-Type: multipart/form-data; boundary=b\r\nContent-Length: ${contentLength}\r\n\r\n`,
    );
    for (const part of parts) client.write(part);
    return statusLine;
  }

  function openConnections(): Promise<number> {
    return new Promise((resolve, reject) =>
      server.server.getConnections((err, count) => (err ? reject(err) : resolve(count))),
    );
  }

  beforeEach(async () => {
    server = Fastify();
    await server.register(multipart);
    server.setErrorHandler((_error, _request, reply) => reply.status(422).send());
    server.post('/', async (request, reply) => {
      await prepareMultipartUploads(request, reply);
      return 'stored';
    });
    await server.listen({ port: 0, host: '127.0.0.1' });
  });

  afterEach(async () => {
    client.destroy();
    server.server.closeAllConnections();
    await server.close();
  });

  it('keeps nothing of the form fields that follow the refusal while the request stays open', async () => {
    const fields = Array.from({ length: 60 }, () => FIELD);
    const before = retainedBytes();
    expect(await send(fields, END.length)).toContain('422');
    await vi.waitFor(() => expect(client.writableLength).toBe(0), { timeout: 5_000 });
    await sleep(200);
    await vi.waitFor(() => expect(retainedBytes() - before).toBeLessThan(10 * MIB), {
      timeout: 2_000,
    });
  });

  it.each([
    ['its type is outside the allow-list', [filePart('image/heic', 512 * KIB), END]],
    ['a text field comes before the file', [textField(4), filePart('image/png', MIB), END]],
  ])('closes its connection after the client left when %s', async (_reason, parts) => {
    expect(await send(parts)).toContain('422');
    client.destroy();
    await vi.waitFor(async () => expect(await openConnections()).toBe(0), { timeout: 2_000 });
  });
});
