import { describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { ConfigModule, type ConfigService } from '@nestjs/config';
import { LocalStorageAdapter } from './local-storage.adapter';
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
});
