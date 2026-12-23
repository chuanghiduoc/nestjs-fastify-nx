import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STORAGE_PORT, type StoragePort } from '@nestjs-fastify-nx/core';
import { GqlThrottlerGuard } from '../throttler/gql-throttler.guard';
import { LocalStorageModule } from './local-storage.module';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const IMAGES_ON_ONE_PAGE = 24;

describe('downloads of the local storage driver', () => {
  let app: NestFastifyApplication;
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'local-download-limit-'));
    const settings = {
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_ROOT: root,
      STORAGE_PUBLIC_ENDPOINT: 'http://localhost',
      STORAGE_LOCAL_SIGNING_SECRET: 'k'.repeat(40),
      UPLOAD_MAX_FILE_BYTES: 1024,
    };
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => settings] }),
        ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 100 }]),
        LocalStorageModule,
      ],
      providers: [{ provide: APP_GUARD, useClass: GqlThrottlerGuard }],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it('serves a page of images within the application-wide limit', async () => {
    const storage = app.get<StoragePort>(STORAGE_PORT);
    await storage.uploadStream('files/u1/a.png', Readable.from([PNG]), {
      contentType: 'image/png',
      size: PNG.length,
    });
    const statuses = new Set<number>();
    for (let image = 0; image < IMAGES_ON_ONE_PAGE; image += 1) {
      const { pathname, search } = new URL(await storage.getSignedUrl('files/u1/a.png'));
      const response = await app.inject({ method: 'GET', url: `${pathname}${search}` });
      statuses.add(response.statusCode);
    }
    expect([...statuses]).toEqual([200]);
  });
});
