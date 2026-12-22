import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { VerificationRetentionService } from './verification-retention.service';

const GRACE_MS = 86_400_000;
const MINUTE_MS = 60_000;

describe('VerificationRetentionService (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  it('deletes only tokens that expired before the grace period', async () => {
    const token = (identifier: string, expiredForMs: number) => ({
      identifier,
      value: identifier,
      expiresAt: new Date(Date.now() - expiredForMs),
    });
    await prisma.db.verification.createMany({
      data: [
        token('expired', GRACE_MS + MINUTE_MS),
        token('within-grace', GRACE_MS - MINUTE_MS),
        token('live', -MINUTE_MS),
      ],
    });

    await expect(new VerificationRetentionService(prisma).purgeExpired()).resolves.toBe(1);

    const remaining = await prisma.db.verification.findMany({ select: { identifier: true } });
    expect(remaining.map(({ identifier }) => identifier).sort()).toEqual(['live', 'within-grace']);
  });
}, 90_000);
