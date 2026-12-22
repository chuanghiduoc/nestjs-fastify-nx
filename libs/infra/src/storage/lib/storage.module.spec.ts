import { describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { Global, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import { ConfigModule, type ConfigService } from '@nestjs/config';
import { LocalStorageAdapter } from './local-storage.adapter';
import { S3StorageAdapter } from './s3-storage.adapter';
import { StorageModule, resolveStorageDriver } from './storage.module';
import { OBJECT_EXPIRY_PORT, STORAGE_PORT, type ObjectExpiryPort } from '@nestjs-fastify-nx/core';

const EPOCH = new Date(0);

async function compileWith(env: Record<string, string>) {
  return Test.createTestingModule({
    imports: [ConfigModule.forRoot({ ignoreEnvFile: true, load: [() => env] }), StorageModule],
  }).compile();
}

function configWith(driver: string | undefined): ConfigService {
  return { get: () => driver } as unknown as ConfigService;
}

describe('resolveStorageDriver', () => {
  it('defaults to s3 when no driver is configured', () => {
    expect(resolveStorageDriver(configWith(undefined))).toBe('s3');
  });

  it('fails loudly on an unknown driver', () => {
    expect(() => resolveStorageDriver(configWith('ftp'))).toThrow(/STORAGE_DRIVER/);
  });
});

describe('StorageModule', () => {
  it('binds the storage port to the local adapter when STORAGE_DRIVER=local', async () => {
    const moduleRef = await compileWith({
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_ROOT: 'unused-root',
    });

    expect(moduleRef.get(STORAGE_PORT)).toBeInstanceOf(LocalStorageAdapter);
    expect(moduleRef.get(OBJECT_EXPIRY_PORT)).toBe(moduleRef.get(STORAGE_PORT));
    await moduleRef.close();
  });

  it('leaves the expiry of s3 objects to the lifecycle rule of the bucket', async () => {
    const moduleRef = await compileWith({ STORAGE_DRIVER: 's3' });
    const expiry = moduleRef.get<ObjectExpiryPort>(OBJECT_EXPIRY_PORT);

    await expect(expiry.deleteObjectsOlderThan('uploads', EPOCH)).resolves.toBe(0);
    await moduleRef.close();
  });

  it('keeps the s3 connection open until the last worker has drained', async () => {
    const order: string[] = [];
    @Injectable()
    class Worker implements OnModuleDestroy {
      onModuleDestroy(): void {
        order.push('worker drained');
      }
    }
    @Global()
    @Module({ providers: [Worker] })
    class WorkerModule {}
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ ignoreEnvFile: true, load: [() => ({ STORAGE_DRIVER: 's3' })] }),
        StorageModule,
        WorkerModule,
      ],
    }).compile();
    const storage = moduleRef.get<S3StorageAdapter>(STORAGE_PORT);
    vi.spyOn(storage['client'], 'destroy').mockImplementation(() => {
      order.push('s3 closed');
    });
    vi.spyOn(storage, 'onModuleInit').mockResolvedValue(undefined);
    await moduleRef.init();

    await moduleRef.close();

    expect(order).toEqual(['worker drained', 's3 closed']);
  });
});
