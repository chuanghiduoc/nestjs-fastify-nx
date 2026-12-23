import { createHash, randomUUID } from 'node:crypto';
import type * as NodeFs from 'node:fs';
import { createWriteStream } from 'node:fs';
import { access, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import Fastify, { type FastifyRequest } from 'fastify';
import multipart from '@fastify/multipart';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareMultipartUploads, removeSpoolFilesOlderThan } from './prepare-multipart-upload';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  return { ...actual, createWriteStream: vi.fn(actual.createWriteStream) };
});

const PNG = Buffer.from('89504e470d0a1a0a0000000000000000', 'hex');

function payload(boundary: string, contents: Buffer[]): Buffer {
  return Buffer.concat(
    contents
      .flatMap((body) => [
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="image.png"\r\nContent-Type: image/png\r\n\r\n`,
        ),
        body,
        Buffer.from('\r\n'),
      ])
      .concat(Buffer.from(`--${boundary}--\r\n`)),
  );
}

async function app(
  onEnter: () => void = () => undefined,
  beforeHandler: (request: FastifyRequest) => Promise<void> = async () => undefined,
) {
  const server = Fastify();
  await server.register(multipart, { limits: { fileSize: 10 * 1024 * 1024 } });
  server.addHook('preHandler', async (request) => {
    const userId = request.headers['x-test-user'];
    if (typeof userId === 'string') Object.assign(request, { user: { userId } });
    await beforeHandler(request);
  });
  server.setErrorHandler((error: unknown, _request, reply) => {
    const status =
      error instanceof Error && 'getStatus' in error && typeof error.getStatus === 'function'
        ? (error.getStatus() as number)
        : 500;
    void reply.status(status).send({ status });
  });
  server.post('/', async (request, reply) => {
    onEnter();
    const files = await prepareMultipartUploads(request, reply);
    expect(await prepareMultipartUploads(request, reply)).toBe(files);
    return Promise.all(
      files.map(async (file) => {
        const stream = file.open();
        return {
          size: file.size,
          digest: file.digest,
          filepath: stream.path,
          body: Buffer.concat(await stream.toArray()).toString('hex'),
        };
      }),
    );
  });
  return server;
}

function uploadHeaders(userId: string) {
  return { 'content-type': 'multipart/form-data; boundary=sample', 'x-test-user': userId };
}

async function holdUpload(
  server: Awaited<ReturnType<typeof app>>,
  userId: string,
  body: Buffer,
): Promise<{ finish: () => Promise<number>; cancel: () => void }> {
  await server.listen({ port: 0, host: '127.0.0.1' });
  const { port } = server.server.address() as AddressInfo;
  const outgoing = httpRequest({
    host: '127.0.0.1',
    port,
    method: 'POST',
    path: '/',
    headers: uploadHeaders(userId),
  });
  const status = new Promise<number>((resolve, reject) => {
    outgoing.once('response', (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    outgoing.once('error', reject);
  });
  outgoing.write(body.subarray(0, 40));
  return {
    finish: () => {
      outgoing.end(body.subarray(40));
      return status;
    },
    cancel: () => {
      status.catch(() => undefined);
      outgoing.destroy();
    },
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

afterEach(() => vi.unstubAllEnvs());

describe('prepareMultipartUploads', () => {
  it('streams multiple files and cleans temporary files after response', async () => {
    const server = await app();
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/',
        headers: { 'content-type': 'multipart/form-data; boundary=sample' },
        payload: payload('sample', [PNG, PNG]),
      });
      expect(response.statusCode).toBe(200);
      const files =
        response.json<{ size: number; digest: string; filepath: string; body: string }[]>();
      expect(files).toHaveLength(2);
      expect(files[0]).toMatchObject({
        size: PNG.length,
        digest: createHash('sha256').update(PNG).digest('hex'),
        body: PNG.toString('hex'),
      });
      await vi.waitFor(async () => {
        for (const file of files) await expect(access(file.filepath)).rejects.toThrow();
      });
    } finally {
      await server.close();
    }
  });

  it('enforces aggregate bytes while streaming', async () => {
    vi.stubEnv('UPLOAD_MAX_TOTAL_BYTES', String(PNG.length + 1));
    const server = await app();
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/',
        headers: { 'content-type': 'multipart/form-data; boundary=sample' },
        payload: payload('sample', [PNG, PNG]),
      });
      expect(response.statusCode).toBe(413);
    } finally {
      await server.close();
    }
  });

  it('enforces the file count limit', async () => {
    vi.stubEnv('UPLOAD_MAX_FILES', '1');
    const server = await app();
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/',
        headers: { 'content-type': 'multipart/form-data; boundary=sample' },
        payload: payload('sample', [PNG, PNG]),
      });
      expect(response.statusCode).toBe(413);
    } finally {
      await server.close();
    }
  });

  it('rejects rather than hangs when the plugin itself caps the file count', async () => {
    vi.stubEnv('UPLOAD_MAX_FILES', '1');
    const server = Fastify();
    await server.register(multipart, {
      limits: { fileSize: 10 * 1024 * 1024, files: 1, parts: 1 },
    });
    server.setErrorHandler((error: unknown, _request, reply) => {
      const status =
        error instanceof Error && 'getStatus' in error && typeof error.getStatus === 'function'
          ? (error.getStatus() as number)
          : 500;
      void reply.status(status).send({ status });
    });
    server.post(
      '/',
      async (request, reply) => (await prepareMultipartUploads(request, reply)).length,
    );
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/',
        headers: { 'content-type': 'multipart/form-data; boundary=sample' },
        payload: payload('sample', [PNG, PNG]),
      });
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
    } finally {
      await server.close();
    }
  });

  it('caps concurrent uploads per user without blocking other users', async () => {
    vi.stubEnv('UPLOAD_MAX_CONCURRENT_REQUESTS', '4');
    vi.stubEnv('UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER', '1');
    let markEntered = (): void => undefined;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const server = await app(() => markEntered());
    let first: Awaited<ReturnType<typeof holdUpload>> | undefined;
    const body = payload('sample', [PNG]);
    const upload = (userId: string) =>
      server.inject({ method: 'POST', url: '/', headers: uploadHeaders(userId), payload: body });
    try {
      first = await holdUpload(server, 'alice', body);
      await entered;
      const blocked = await upload('alice');
      expect(blocked.statusCode).toBe(429);
      expect(blocked.headers['retry-after']).toBe('1');
      expect((await upload('bob')).statusCode).toBe(200);
      expect(await first.finish()).toBe(200);
      first = undefined;
      expect((await upload('alice')).statusCode).toBe(200);
    } finally {
      first?.cancel();
      await server.close();
    }
  });

  it('reports a client that disconnects during the upload as a client error', async () => {
    const entered = deferred();
    const server = await app(entered.resolve);
    const answered = new Promise<number>((resolve) => {
      server.addHook('onSend', async (_request, reply) => resolve(reply.statusCode));
    });
    try {
      const upload = await holdUpload(server, 'alice', payload('sample', [PNG]));
      await entered.promise;
      upload.cancel();
      expect(await answered).toBe(400);
    } finally {
      await server.close();
    }
  });

  it('cancels the storage stage with a client error when the client disconnects', async () => {
    const received = deferred();
    const server = Fastify();
    await server.register(multipart);
    const reason = new Promise<unknown>((resolve) => {
      server.post('/', async (request, reply) => {
        const [file] = await prepareMultipartUploads(request, reply);
        file.signal.addEventListener('abort', () => resolve(file.signal.reason));
        received.resolve();
        await reason;
      });
    });
    try {
      const body = payload('sample', [PNG]);
      const upload = await holdUpload(server, 'alice', body);
      void upload.finish().catch(() => undefined);
      await received.promise;
      upload.cancel();
      expect(await reason).toMatchObject({ status: 400 });
    } finally {
      await server.close();
    }
  });

  it('holds no slot for a client that disconnected before the handler ran', async () => {
    vi.stubEnv('UPLOAD_MAX_CONCURRENT_REQUESTS', '1');
    vi.stubEnv('UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER', '1');
    const held = deferred();
    const disconnected = deferred();
    const gate = deferred();
    const entered = deferred();
    const server = await app(entered.resolve, async (request) => {
      if (request.headers['x-test-hold'] !== 'true') return;
      request.raw.once('close', disconnected.resolve);
      held.resolve();
      await gate.promise;
    });
    const body = payload('sample', [PNG]);
    try {
      await server.listen({ port: 0, host: '127.0.0.1' });
      const { port } = server.server.address() as AddressInfo;
      const outgoing = httpRequest({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/',
        headers: { ...uploadHeaders('alice'), 'x-test-hold': 'true' },
      });
      outgoing.once('error', () => undefined);
      outgoing.write(body.subarray(0, 40));
      await held.promise;
      outgoing.destroy();
      await disconnected.promise;
      gate.resolve();
      await entered.promise;

      const next = await server.inject({
        method: 'POST',
        url: '/',
        headers: uploadHeaders('alice'),
        payload: body,
      });
      expect(next.statusCode).toBe(200);
    } finally {
      await server.close();
    }
  });

  it('answers 503 with a retry hint when the spool has no space left', async () => {
    vi.mocked(createWriteStream).mockImplementationOnce(
      () =>
        new Writable({
          write(_chunk, _encoding, callback) {
            callback(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
          },
        }) as unknown as ReturnType<typeof createWriteStream>,
    );
    const server = await app();
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/',
        headers: uploadHeaders('alice'),
        payload: payload('sample', [PNG]),
      });
      expect(response.statusCode).toBe(503);
      expect(response.headers['retry-after']).toBe('30');
    } finally {
      await server.close();
    }
  });

  it('spools into UPLOAD_SPOOL_DIR and sweeps a file an earlier process abandoned there', async () => {
    const spool = await mkdtemp(join(tmpdir(), 'upload-spool-'));
    vi.stubEnv('UPLOAD_SPOOL_DIR', spool);
    const abandoned = join(spool, `upload-${randomUUID()}`);
    await writeFile(abandoned, 'x');
    const longAgo = new Date(Date.now() - 2 * 900_000 - 60_000);
    await utimes(abandoned, longAgo, longAgo);
    const server = await app();
    try {
      const response = await server.inject({
        method: 'POST',
        url: '/',
        headers: uploadHeaders('alice'),
        payload: payload('sample', [PNG]),
      });
      expect(response.statusCode).toBe(200);
      const [file] = response.json<{ filepath: string }[]>();
      expect(dirname(file.filepath)).toBe(spool);
      await vi.waitFor(() => expect(access(abandoned)).rejects.toThrow());
    } finally {
      await server.close();
      await rm(spool, { recursive: true, force: true });
    }
  });

  it('sweeps only its own spool files, and only those older than the cutoff', async () => {
    const spool = await mkdtemp(join(tmpdir(), 'upload-spool-'));
    const abandoned = join(spool, `upload-${randomUUID()}`);
    const inFlight = join(spool, `upload-${randomUUID()}`);
    const foreign = join(spool, 'operator-notes.txt');
    for (const path of [abandoned, inFlight, foreign]) await writeFile(path, 'x');
    const longAgo = new Date(Date.now() - 3_600_000);
    await utimes(abandoned, longAgo, longAgo);
    await utimes(foreign, longAgo, longAgo);
    try {
      await removeSpoolFilesOlderThan(spool, Date.now() - 1_800_000);

      await expect(access(abandoned)).rejects.toThrow();
      await expect(access(inFlight)).resolves.toBeUndefined();
      await expect(access(foreign)).resolves.toBeUndefined();
    } finally {
      await rm(spool, { recursive: true, force: true });
    }
  });

  it('keeps the process-wide cap across users', async () => {
    vi.stubEnv('UPLOAD_MAX_CONCURRENT_REQUESTS', '1');
    vi.stubEnv('UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER', '1');
    let markEntered = (): void => undefined;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const server = await app(() => markEntered());
    let first: Awaited<ReturnType<typeof holdUpload>> | undefined;
    const body = payload('sample', [PNG]);
    try {
      first = await holdUpload(server, 'alice', body);
      await entered;
      const blocked = await server.inject({
        method: 'POST',
        url: '/',
        headers: uploadHeaders('bob'),
        payload: body,
      });
      expect(blocked.statusCode).toBe(429);
      expect(await first.finish()).toBe(200);
      first = undefined;
    } finally {
      first?.cancel();
      await server.close();
    }
  });
});
