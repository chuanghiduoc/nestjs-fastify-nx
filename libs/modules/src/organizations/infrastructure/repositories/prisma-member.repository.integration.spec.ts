import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMigratedTestDatabase, DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import {
  PLATFORM_ROLES,
  SYSTEM_ROLES,
  USER_STATUS,
  type DecodedCursor,
} from '@nestjs-fastify-nx/shared';
import { PrismaMemberRepository } from './prisma-member.repository';

const ORG_ID = '019dd1a5-9235-70db-8d57-54ef90300001';
const OTHER_ORG_ID = '019dd1a5-9235-70db-8d57-54ef90300002';

describe('PrismaMemberRepository (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let repository: PrismaMemberRepository;
  let cleaner: DatabaseCleaner;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    repository = new PrismaMemberRepository(prisma);
    cleaner = new DatabaseCleaner(prisma.db);
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    await prisma.db.organization.createMany({
      data: [
        { id: ORG_ID, name: 'Members', slug: 'members' },
        { id: OTHER_ORG_ID, name: 'Other', slug: 'other' },
      ],
    });
  });

  async function createUser(email: string, name = email): Promise<string> {
    const user = await prisma.db.user.create({ data: { email, name } });
    return user.id;
  }

  async function join(
    email: string,
    role: string = SYSTEM_ROLES.MEMBER,
    organizationId = ORG_ID,
  ): Promise<string> {
    const userId = await createUser(email);
    await prisma.db.member.create({ data: { organizationId, userId, role } });
    return userId;
  }

  it('returns the membership role and never the platform role', async () => {
    const userId = await join('staff@test.com', SYSTEM_ROLES.VIEWER);
    await prisma.db.user.update({ where: { id: userId }, data: { role: PLATFORM_ROLES.ADMIN } });

    const { items } = await repository.findAllCursor({ organizationId: ORG_ID, limit: 10 });

    expect(items).toEqual([
      {
        id: userId,
        email: 'staff@test.com',
        name: 'staff@test.com',
        role: SYSTEM_ROLES.VIEWER,
        status: USER_STATUS.ACTIVE,
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        membership: { id: expect.any(String), createdAt: expect.any(Date) },
      },
    ]);
  });

  it('returns the newest membership first, whatever the age of the account', async () => {
    const oldAccount = await createUser('old-account@test.com');
    const newAccount = await join('new-account@test.com');
    await prisma.db.member.create({
      data: { organizationId: ORG_ID, userId: oldAccount, role: SYSTEM_ROLES.MEMBER },
    });

    const first = await repository.findAllCursor({ organizationId: ORG_ID, limit: 1 });
    const second = await repository.findAllCursor({
      organizationId: ORG_ID,
      limit: 1,
      startingAfter: first.items[0].membership,
    });

    expect([...first.items, ...second.items].map(({ id }) => id)).toEqual([oldAccount, newAccount]);
  });

  it('paginates 30 members into 3 pages of 10 with no overlaps', async () => {
    for (let i = 0; i < 30; i++) await join(`bulk${i}@test.com`);

    const seenIds = new Set<string>();
    let startingAfter: DecodedCursor | undefined;
    for (const hasMore of [true, true, false]) {
      const page = await repository.findAllCursor({
        organizationId: ORG_ID,
        limit: 10,
        startingAfter,
      });
      expect(page.items).toHaveLength(10);
      expect(page.hasMore).toBe(hasMore);
      page.items.forEach(({ id }) => seenIds.add(id));
      startingAfter = page.items[page.items.length - 1].membership;
    }

    expect(seenIds.size).toBe(30);
  });

  it('never returns a user who belongs to another organization', async () => {
    const mine = await join('mine@test.com');
    await join('theirs@test.com', SYSTEM_ROLES.MEMBER, OTHER_ORG_ID);

    const { items } = await repository.findAllCursor({ organizationId: ORG_ID, limit: 10 });

    expect(items.map(({ id }) => id)).toEqual([mine]);
  });

  it('excludes a user with no membership at all', async () => {
    await createUser('orphan@test.com');

    const { items } = await repository.findAllCursor({ organizationId: ORG_ID, limit: 10 });

    expect(items).toHaveLength(0);
  });

  it('filters by account status', async () => {
    await join('active@test.com');
    const banned = await join('banned@test.com');
    await prisma.db.user.update({ where: { id: banned }, data: { status: USER_STATUS.BANNED } });

    const { items } = await repository.findAllCursor({
      organizationId: ORG_ID,
      limit: 10,
      status: USER_STATUS.BANNED,
    });

    expect(items.map(({ id }) => id)).toEqual([banned]);
  });

  it.each([
    ['ALPHA', 'alpha@test.com'],
    ['50%off', '50%off@test.com'],
    ['has_underscore', 'has_underscore@test.com'],
  ])('searches for %s as literal text and ignores case', async (search, expected) => {
    await join('alpha@test.com');
    await join('50%off@test.com');
    await join('has_underscore@test.com');
    await join('50-off-hasXunderscore@test.com');

    const { items } = await repository.findAllCursor({ organizationId: ORG_ID, limit: 10, search });

    expect(items.map(({ email }) => email)).toEqual([expected]);
  });

  it.each(['admin', 'admin,billing', 'billing,admin', 'billing,admin,support'])(
    'matches the role inside the stored list "%s"',
    async (storedRole) => {
      await prisma.db.organizationRole.createMany({
        data: ['support', 'superadmin', 'admin2'].map((role) => ({
          organizationId: ORG_ID,
          role,
          permission: '{}',
        })),
      });
      const holder = await join('holder@test.com', storedRole);
      await join('similar@test.com', 'superadmin,admin2');

      const { items } = await repository.findAllCursor({
        organizationId: ORG_ID,
        limit: 10,
        role: SYSTEM_ROLES.ADMIN,
      });

      expect(items.map(({ id }) => id)).toEqual([holder]);
    },
  );

  it('keeps the organization scope when role and search are combined', async () => {
    const mine = await join('admin-mine@test.com', SYSTEM_ROLES.ADMIN);
    await join('admin-theirs@test.com', SYSTEM_ROLES.ADMIN, OTHER_ORG_ID);

    const { items } = await repository.findAllCursor({
      organizationId: ORG_ID,
      limit: 10,
      role: SYSTEM_ROLES.ADMIN,
      search: 'admin-',
    });

    expect(items.map(({ id }) => id)).toEqual([mine]);
  });

  it('paginates role-filtered results with the same cursor semantics', async () => {
    for (let i = 0; i < 3; i++) await join(`paged-admin${i}@test.com`, SYSTEM_ROLES.ADMIN);
    await join('paged-member@test.com');
    const filter = { organizationId: ORG_ID, limit: 2, role: SYSTEM_ROLES.ADMIN };

    const first = await repository.findAllCursor(filter);
    const second = await repository.findAllCursor({
      ...filter,
      startingAfter: first.items[first.items.length - 1].membership,
    });

    expect(first.items).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    expect(second.items).toHaveLength(1);
    expect(second.hasMore).toBe(false);
  });
});
