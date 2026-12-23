import type * as NodeFs from 'node:fs';
import { createRequire } from 'node:module';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ConfigService } from '@nestjs/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalStorageAdapter } from './local-storage.adapter';

const fs = createRequire(import.meta.url)('node:fs') as typeof NodeFs;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

describe.skipIf(process.platform === 'win32')('durability of the local driver', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'audit-upl-09-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it('flushes the object, its metadata and their directories before it reports success', async () => {
    const values: Record<string, unknown> = {
      STORAGE_LOCAL_ROOT: root,
      STORAGE_BUCKET: 'uploads',
      STORAGE_LOCAL_SIGNING_SECRET: 'k'.repeat(40),
      STORAGE_PUBLIC_ENDPOINT: 'http://localhost',
    };
    const storage = new LocalStorageAdapter({
      get: (key: string, fallback?: unknown) => values[key] ?? fallback,
    } as unknown as ConfigService);
    const probe = await open(root, 'r');
    const handleSync = vi.spyOn(Object.getPrototypeOf(probe) as { sync(): Promise<void> }, 'sync');
    await probe.close();
    const streamSync = vi.spyOn(fs, 'fsync');

    await storage.uploadStream('files/u/a.png', Readable.from([PNG]), {
      contentType: 'image/png',
      size: PNG.length,
    });

    expect(streamSync.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(handleSync.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});
