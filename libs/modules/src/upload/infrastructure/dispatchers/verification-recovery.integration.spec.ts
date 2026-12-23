import { createServer, type AddressInfo, type Server } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StoragePort } from '@nestjs-fastify-nx/core';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import { VerifyUploadCommand, VerifyUploadHandler } from '../../application/commands/verify-upload';
import type { UploadVerificationRequest } from '../../application/ports/upload-verification.dispatcher';
import { readUploadLimits } from '../../application/upload-limits';
import type { StoredFileRepositoryPort } from '../../domain/ports/stored-file-repository.port';
import { ClamdMalwareScannerAdapter } from '../scanners/clamd-malware-scanner.adapter';
import { BullMqUploadVerificationDispatcher } from './bullmq-upload-verification.dispatcher';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const REQUEST: UploadVerificationRequest = {
  organizationId: '01900000-0000-7000-8000-00000000a001',
  key: 'files/u/f.png',
  declaredContentType: 'image/png',
  bucket: 'uploads',
};
const SCAN_TIMEOUT_REPLY = 'stream: Heuristics.Limits.Exceeded.MaxScanTime FOUND\0';

describe('verification after a scanner outage', () => {
  let container: StartedRedisContainer;
  let connection: ConnectionOptions;
  let clamd: Server | undefined;

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    container = await new RedisContainer(composeServiceImage('redis-queue')).start();
    connection = {
      host: container.getHost(),
      port: container.getPort(),
      maxRetriesPerRequest: null,
    };
  }, 90_000);

  afterAll(async () => {
    clamd?.close();
    await container?.stop();
  });

  it('one scan timeout after the outage does not delete the file', async () => {
    const reserved = createServer();
    await new Promise<void>((resolve) => reserved.listen(0, '127.0.0.1', resolve));
    const { port } = reserved.address() as AddressInfo;
    await new Promise<void>((resolve) => reserved.close(() => resolve()));

    const row = { status: 'VERIFYING', failureReason: null as string | null };
    const deleted: string[] = [];
    const storage = {
      readRange: async () => PNG,
      head: async () => ({
        size: PNG.length,
        contentType: 'image/png',
        bucket: 'uploads',
        etag: '"e"',
      }),
      readStream: async () => ({
        async *[Symbol.asyncIterator]() {
          yield PNG;
        },
        close: () => undefined,
      }),
      delete: async (key: string) => void deleted.push(key),
    };
    const files = {
      transitionByKey: async (
        _key: string,
        from: string,
        to: string,
        patch: { failureReason: string | null },
      ) => {
        if (row.status !== from) return false;
        Object.assign(row, { status: to, failureReason: patch.failureReason });
        return true;
      },
      findByKey: async () => row,
    };
    const settings: Record<string, unknown> = {
      MALWARE_SCANNER_ENABLED: true,
      MALWARE_SCANNER_HOST: '127.0.0.1',
      MALWARE_SCANNER_PORT: port,
      MALWARE_SCANNER_TIMEOUT_MS: 5_000,
      MALWARE_SCANNER_MAX_BYTES: 2_147_483_648,
    };
    const config = { get: (name: string) => settings[name] } as unknown as ConfigService<
      never,
      true
    >;
    const handler = new VerifyUploadHandler(
      storage as unknown as StoragePort,
      files as unknown as StoredFileRepositoryPort,
      new ClamdMalwareScannerAdapter(config),
      { ...readUploadLimits(), malwareScanEnabled: true, maxFileBytes: 1024 },
    );
    const verifyLikeTheWorker = async ({
      data,
      attemptsMade,
      opts,
    }: Job<UploadVerificationRequest>) => {
      const finalAttempt = attemptsMade + 1 >= (opts.attempts ?? 1);
      await handler.execute(new VerifyUploadCommand({ ...data, finalAttempt }));
    };
    const queue = new Queue('upload-verification', { connection });
    const worker = new Worker(queue.name, verifyLikeTheWorker, { connection });
    worker.on('error', () => undefined);
    const dispatcher = new BullMqUploadVerificationDispatcher(queue);

    try {
      await dispatcher.dispatch(REQUEST);
      await vi.waitFor(async () => expect((await queue.getJobCounts('failed'))['failed']).toBe(1), {
        timeout: 30_000,
        interval: 250,
      });

      const replies = [SCAN_TIMEOUT_REPLY, 'stream: OK\0'];
      clamd = createServer((socket) => {
        socket.on('error', () => undefined);
        socket.on('data', (chunk: Buffer) => {
          if (chunk.subarray(-4).equals(Buffer.alloc(4)))
            socket.end(replies.shift() ?? 'stream: OK\0');
        });
      });
      await new Promise<void>((resolve) => clamd?.listen(port, '127.0.0.1', resolve));

      await dispatcher.dispatch(REQUEST);
      const deadline = Date.now() + 12_000;
      while (row.status === 'VERIFYING' && Date.now() < deadline) await sleep(100);

      expect({ status: row.status, deleted }).toEqual({ status: 'READY', deleted: [] });
    } finally {
      await worker.close(true);
      await queue.close();
    }
  }, 60_000);
});
