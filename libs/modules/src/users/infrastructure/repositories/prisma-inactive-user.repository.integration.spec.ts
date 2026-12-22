import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMigratedTestDatabase,
  DatabaseCleaner,
  type TestDatabase,
} from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId, SYSTEM_ROLES, USER_STATUS } from '@nestjs-fastify-nx/shared';
import { PurgeInactiveUsersHandler } from '../../application/commands/purge-inactive-users';
import { isRefusedDeletion, PrismaInactiveUserRepository } from './prisma-inactive-user.repository';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const RETENTION_MS = 90 * DAY_MS;

describe('PrismaInactiveUserRepository (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let cleaner: DatabaseCleaner;
  let repository: PrismaInactiveUserRepository;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    repository = new PrismaInactiveUserRepository(prisma);
    cleaner = new DatabaseCleaner(prisma.db);
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(() => cleaner.truncateAll());
  afterEach(() => vi.unstubAllEnvs());

  async function seedUser(name: string, status: string, unchangedForMs: number): Promise<string> {
    const id = generateId();
    await prisma.db.user.create({
      data: {
        id,
        name,
        email: `${name}@purge.local`,
        status,
        statusChangedAt: new Date(Date.now() - unchangedForMs),
      },
    });
    return id;
  }

  async function remainingNames(): Promise<string[]> {
    const users = await prisma.db.user.findMany({ select: { name: true } });
    return users.map(({ name }) => name).sort();
  }

  it('purges only users that stayed inactive past the retention window', async () => {
    await seedUser('expired', USER_STATUS.INACTIVE, RETENTION_MS + MINUTE_MS);
    await seedUser('recent', USER_STATUS.INACTIVE, RETENTION_MS - MINUTE_MS);
    await seedUser('active', USER_STATUS.ACTIVE, RETENTION_MS + MINUTE_MS);

    const result = await new PurgeInactiveUsersHandler(repository).execute();

    expect(result).toEqual({ purged: 1, retained: 0 });
    expect(await remainingNames()).toEqual(['active', 'recent']);
  });

  it('keeps the only owner of a shared organization and still reaches the users after it', async () => {
    vi.stubEnv('USER_PURGE_BATCH_SIZE', '1');
    const owner = await seedUser('owner', USER_STATUS.INACTIVE, RETENTION_MS + MINUTE_MS);
    const member = await seedUser('member', USER_STATUS.ACTIVE, 0);
    await seedUser('expired', USER_STATUS.INACTIVE, RETENTION_MS + MINUTE_MS);
    const organizationId = generateId();
    await prisma.db.organization.create({
      data: { id: organizationId, name: 'Shared', slug: 'shared' },
    });
    await prisma.db.member.createMany({
      data: [
        { organizationId, userId: owner, role: SYSTEM_ROLES.OWNER },
        { organizationId, userId: member, role: SYSTEM_ROLES.MEMBER },
      ],
    });

    const result = await new PurgeInactiveUsersHandler(repository).execute();

    expect(result).toEqual({ purged: 1, retained: 1 });
    expect(await remainingNames()).toEqual(['member', 'owner']);
  });

  it('keeps a user who was reactivated after the scan', async () => {
    const id = await seedUser('returning', USER_STATUS.INACTIVE, RETENTION_MS + MINUTE_MS);
    const changedBefore = new Date(Date.now() - RETENTION_MS);
    await expect(repository.findInactiveIds({ changedBefore, limit: 10 })).resolves.toEqual([id]);
    await prisma.db.user.update({ where: { id }, data: { status: USER_STATUS.ACTIVE } });

    await expect(repository.deleteInactive([id], changedBefore)).resolves.toEqual({
      outcome: 'deleted',
      count: 0,
    });

    expect(await remainingNames()).toEqual(['returning']);
  });

  it('treats a lost write conflict as a refusal and any other failure as an error', () => {
    const conflict = {
      meta: { driverAdapterError: { cause: { kind: 'TransactionWriteConflict' } } },
    };

    expect(isRefusedDeletion(conflict)).toBe(true);
    expect(isRefusedDeletion(new Error('connection lost'))).toBe(false);
  });
}, 90_000);
