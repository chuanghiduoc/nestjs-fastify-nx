import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import { PrismaInvitationRepository } from './prisma-invitation.repository';

const RETENTION_DAYS = 30;
const RETENTION_MS = RETENTION_DAYS * 86_400_000;
const MINUTE_MS = 60_000;

describe('PrismaInvitationRepository (integration)', () => {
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

  it('deletes expired invitations of every status past the retention window', async () => {
    const organizationId = generateId();
    const inviterId = generateId();
    await prisma.db.user.create({
      data: { id: inviterId, name: 'Inviter', email: 'inviter@purge.local' },
    });
    await prisma.db.organization.create({
      data: { id: organizationId, name: 'Purge', slug: 'purge' },
    });
    const invitation = (email: string, status: string, expiredForMs: number) => ({
      organizationId,
      inviterId,
      email,
      status,
      expiresAt: new Date(Date.now() - expiredForMs),
    });
    await prisma.db.invitation.createMany({
      data: [
        invitation('old-pending@purge.local', 'pending', RETENTION_MS + MINUTE_MS),
        invitation('old-accepted@purge.local', 'accepted', RETENTION_MS + MINUTE_MS),
        invitation('recent@purge.local', 'pending', RETENTION_MS - MINUTE_MS),
      ],
    });

    await expect(
      new PrismaInvitationRepository(prisma).deleteExpired(RETENTION_DAYS, 10),
    ).resolves.toBe(2);

    await expect(prisma.db.invitation.findMany({ select: { email: true } })).resolves.toEqual([
      { email: 'recent@purge.local' },
    ]);
  });
}, 90_000);
