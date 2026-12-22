import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMigratedTestDatabase, DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { SYSTEM_ROLES, generateId } from '@nestjs-fastify-nx/shared';
import { PrismaOrganizationMembershipRepository } from './prisma-organization-membership.repository';

describe('PrismaOrganizationMembershipRepository (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let cleaner: DatabaseCleaner;
  let memberships: PrismaOrganizationMembershipRepository;
  let organizationId: string;
  let userId: string;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    cleaner = new DatabaseCleaner(prisma.db);
    memberships = new PrismaOrganizationMembershipRepository(prisma);
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    const user = await prisma.db.user.create({
      data: { name: 'Holder', email: 'holder@membership.test' },
    });
    const organization = await prisma.db.organization.create({
      data: { name: 'Membership', slug: 'membership' },
    });
    userId = user.id;
    organizationId = organization.id;
    await prisma.db.member.create({ data: { organizationId, userId, role: SYSTEM_ROLES.OWNER } });
  });

  it('tells a member from a stranger', async () => {
    const [member, stranger] = await prisma.transaction(async () => [
      await memberships.holdMembership(organizationId, userId),
      await memberships.holdMembership(organizationId, generateId()),
    ]);

    expect(member).toBe(true);
    expect(stranger).toBe(false);
  });

  it('refuses to run outside a transaction, where the lock would end at once', async () => {
    await expect(memberships.holdMembership(organizationId, userId)).rejects.toThrow(
      'requires an active transaction',
    );
  });
});
