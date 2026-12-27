import { once } from 'node:events';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, Worker, type Job } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STORAGE_PORT } from '@nestjs-fastify-nx/core';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { composeServiceImage, createModuleHarness } from '@nestjs-fastify-nx/testing';
import type { ModuleHarness } from '@nestjs-fastify-nx/testing';
import { VerifyUploadCommand } from '../../application/commands/verify-upload';
import type { UploadVerificationRequest } from '../../application/ports/upload-verification.dispatcher';
import { MALWARE_SCANNER_PORT } from '../../domain/ports/malware-scanner.port';
import { STORED_FILE_STATUS } from '../../domain/stored-file-status';
import { InMemoryObjectStorage } from '../../testing/in-memory-object-storage';
import { fileRow, PNG } from '../../testing/stored-file-rows';
import { UploadVerificationModule } from '../../upload.module';
import {
  ClamdMalwareScannerAdapter,
  type ClamdEnv,
} from '../scanners/clamd-malware-scanner.adapter';
import { BullMqUploadVerificationDispatcher } from './bullmq-upload-verification.dispatcher';

const SCAN_TIMEOUT_REPLY = 'stream: Heuristics.Limits.Exceeded.MaxScanTime FOUND\0';
const CLEAN_REPLY = 'stream: OK\0';
const END_OF_STREAM = Buffer.alloc(4);

async function reservePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

async function startScanner(port: number, replies: string[]): Promise<Server> {
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      if (chunk.subarray(-4).equals(END_OF_STREAM)) socket.end(replies.shift() ?? CLEAN_REPLY);
    });
  }).listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

describe('verification after a scanner outage', () => {
  let container: StartedRedisContainer;
  let harness: ModuleHarness<PrismaService>;
  let queue: Queue;
  let worker: Worker;
  let scanner: Server | undefined;
  let scannerPort: number;
  const storage = new InMemoryObjectStorage();

  const verifyLikeTheWorker = ({ data, attemptsMade, opts }: Job<UploadVerificationRequest>) => {
    const finalAttempt = attemptsMade + 1 >= (opts.attempts ?? 1);
    return harness.inOrganization(data.organizationId, () =>
      harness.execute(new VerifyUploadCommand({ ...data, finalAttempt })),
    );
  };

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'error'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    scannerPort = await reservePort();
    const settings = new ConfigService<ClamdEnv, true>({
      MALWARE_SCANNER_ENABLED: true,
      MALWARE_SCANNER_HOST: '127.0.0.1',
      MALWARE_SCANNER_PORT: scannerPort,
      MALWARE_SCANNER_TIMEOUT_MS: 5_000,
      MALWARE_SCANNER_MAX_BYTES: 2_147_483_648,
    });
    harness = await createModuleHarness({
      imports: [UploadVerificationModule],
      prisma: PrismaService,
      role: 'worker',
      overrides: [
        { provide: STORAGE_PORT, useValue: storage },
        { provide: MALWARE_SCANNER_PORT, useValue: new ClamdMalwareScannerAdapter(settings) },
      ],
    });
    container = await new RedisContainer(composeServiceImage('redis-queue')).start();
    const connection = {
      host: container.getHost(),
      port: container.getPort(),
      maxRetriesPerRequest: null,
    };
    queue = new Queue('upload-verification', { connection });
    worker = new Worker(queue.name, verifyLikeTheWorker, { connection });
    worker.on('error', () => undefined);
  });

  afterAll(async () => {
    scanner?.close();
    await worker?.close(true);
    await queue?.close();
    await container?.stop();
    await harness?.close();
    vi.restoreAllMocks();
  });

  it('one scan timeout after the outage does not delete the file', async () => {
    const file = fileRow({ status: STORED_FILE_STATUS.VERIFYING });
    const { id, key, organizationId, bucket } = file;
    await harness.owner.db.orm.public.StoredFile.create(file);
    storage.put(key, PNG);
    const request = { organizationId, key, bucket, declaredContentType: 'image/png' };
    const dispatcher = new BullMqUploadVerificationDispatcher(queue);
    const statusOf = async () =>
      (await harness.owner.db.orm.public.StoredFile.where({ id }).firstOrThrow()).status;

    await dispatcher.dispatch(request);
    await vi.waitFor(async () => expect(await queue.getFailedCount()).toBe(1), {
      timeout: 30_000,
      interval: 250,
    });
    scanner = await startScanner(scannerPort, [SCAN_TIMEOUT_REPLY, CLEAN_REPLY]);
    await dispatcher.dispatch(request);

    await vi.waitFor(async () => expect(await statusOf()).toBe(STORED_FILE_STATUS.READY), {
      timeout: 12_000,
      interval: 100,
    });
    expect(storage.keys()).toEqual([key]);
  }, 60_000);
});
