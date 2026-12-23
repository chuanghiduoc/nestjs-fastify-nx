import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import { PrismaOrganizationRepository } from './prisma-organization.repository';

const MIN_AGE_DAYS = 1;
const DAY_MS = 86_400_000;

describe('PrismaOrganizationRepository (integration)', () => {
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

  it('deletes the organizations without members that are older than the minimum age', async () => {
    const userId = generateId();
    await prisma.db.user.create({
      data: { id: userId, name: 'Owner', email: 'owner@purge.local' },
    });
    const old = new Date(Date.now() - MIN_AGE_DAYS * DAY_MS - 60_000);
    const organization = (slug: string, createdAt: Date) => ({ name: slug, slug, createdAt });
    await prisma.db.organization.create({
      data: { ...organization('active', old), members: { create: { userId, role: 'owner' } } },
    });
    await prisma.db.organization.create({
      data: { ...organization('abandoned', old), teams: { create: { name: 'Team' } } },
    });
    await prisma.db.organization.create({ data: organization('new', new Date()) });

    await expect(
      new PrismaOrganizationRepository(prisma).deleteMemberless(MIN_AGE_DAYS, 10),
    ).resolves.toBe(1);

    await expect(
      prisma.db.organization.findMany({ select: { slug: true }, orderBy: { slug: 'asc' } }),
    ).resolves.toEqual([{ slug: 'active' }, { slug: 'new' }]);
  });
});
