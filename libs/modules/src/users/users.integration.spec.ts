import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getQueueToken } from '@nestjs/bullmq';
import { DatabaseModule, PrismaService } from '@nestjs-fastify-nx/infra/database';
import {
  DOMAIN_EVENTS,
  generateId,
  QUEUE_NAMES,
  SYSTEM_ROLES,
  USER_STATUS,
  type UserStatusValue,
} from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { PurgeInactiveUsersCommand } from './application/commands/purge-inactive-users';
import { GetUserProfileQuery } from './application/queries/get-user-profile';
import {
  USER_DIRECTORY_PORT,
  userLoggedInPayloadSchema,
  userLoggedOutPayloadSchema,
  userRegisteredPayloadSchema,
  type UserDirectoryPort,
} from './contract';
import { UsersMaintenanceModule } from './users-maintenance.module';
import { UsersModule } from './users.module';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const RETENTION_MS = 90 * DAY_MS;

type Harness = ModuleHarness<PrismaService>;

describe('users', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [DatabaseModule, UsersModule],
      prisma: PrismaService,
      replica: 'stale',
      overrides: [{ provide: getQueueToken(QUEUE_NAMES.EMAIL_NOTIFICATION), useValue: {} }],
    });
  });

  afterAll(() => harness?.close());

  beforeEach(() => harness.reset());

  const times = { createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-02') };
  const seedUser = async () => {
    const id = generateId();
    await harness.owner.db.user.create({
      data: { id, email: 'ada@test.local', name: 'Ada', role: 'ADMIN', ...times },
    });
    return id;
  };
  const profileOf = (id: string) => harness.query(new GetUserProfileQuery(id));
  const identityOf = (id: string) =>
    harness.module.get<UserDirectoryPort>(USER_DIRECTORY_PORT, { strict: false }).getIdentity(id);

  it('return the profile of a new user immediately', async () => {
    const id = await seedUser();

    expect(await profileOf(id)).toEqual({
      id,
      email: 'ada@test.local',
      name: 'Ada',
      role: 'ADMIN',
      status: 'ACTIVE',
      ...times,
    });
  });

  it('give other contexts only the name and the email', async () => {
    expect(await identityOf(await seedUser())).toEqual({ name: 'Ada', email: 'ada@test.local' });
  });

  it.each([
    { reader: 'the profile', read: profileOf },
    { reader: 'the directory', read: identityOf },
  ])('answer not_found through $reader for an unknown id', async ({ read }) => {
    await expect(read(generateId())).rejects.toMatchObject({
      kind: 'not_found',
      code: 'user_not_found',
      violations: [{ path: 'userId' }],
    });
  });

  it('report the registration, the login and the logout in the published format', async () => {
    const userId = await seedUser();
    const session = await harness.owner.db.session.create({
      data: {
        userId,
        token: 'session-token',
        expiresAt: new Date(Date.now() + DAY_MS),
        ipAddress: '203.0.113.5',
      },
    });
    await harness.owner.db.session.delete({ where: { id: session.id } });

    const reported = await harness.reportedEvents('users');
    const payloadOf = (eventType: string) =>
      reported.find((event) => event.eventType === eventType && event.aggregateId === userId)
        ?.payload;

    expect(userRegisteredPayloadSchema.parse(payloadOf(DOMAIN_EVENTS.USERS_REGISTERED))).toEqual({
      email: 'ada@test.local',
    });
    expect(userLoggedInPayloadSchema.parse(payloadOf(DOMAIN_EVENTS.USERS_LOGGED_IN))).toEqual({
      sessionId: session.id,
      ip: '203.0.113.5',
    });
    expect(
      userLoggedOutPayloadSchema.parse(payloadOf(DOMAIN_EVENTS.USERS_LOGGED_OUT)),
    ).toMatchObject({ tokenId: session.id, ip: '203.0.113.5' });
  });
});

describe('inactive user purge', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [UsersMaintenanceModule],
      prisma: PrismaService,
      role: 'scheduler',
    });
  });

  afterAll(() => harness?.close());

  beforeEach(() => harness.reset());

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function seedUser(name: string, status: UserStatusValue, unchangedForMs: number) {
    const id = generateId();
    await harness.owner.db.user.create({
      data: {
        id,
        name,
        email: `${name}@test.local`,
        status,
        statusChangedAt: new Date(Date.now() - unchangedForMs),
      },
    });
    return id;
  }
  const seedExpired = (name: string) =>
    seedUser(name, USER_STATUS.INACTIVE, RETENTION_MS + MINUTE_MS);
  const purge = () => harness.asSystem(() => harness.execute(new PurgeInactiveUsersCommand()));
  const remaining = async () => {
    const users = await harness.owner.db.user.findMany({ select: { name: true } });
    return users.map(({ name }) => name).sort();
  };

  it('deletes only users who stayed inactive after the retention time', async () => {
    await seedExpired('expired');
    await seedUser('recent', USER_STATUS.INACTIVE, RETENTION_MS - MINUTE_MS);
    await seedUser('active', USER_STATUS.ACTIVE, RETENTION_MS + MINUTE_MS);

    expect(await purge()).toEqual({ purged: 1, retained: 0 });
    expect(await remaining()).toEqual(['active', 'recent']);
  });

  it.each(['1', '10'])(
    'keeps the only owner of a shared organization and deletes the others (batch of %s)',
    async (batchSize) => {
      vi.stubEnv('USER_PURGE_BATCH_SIZE', batchSize);
      const organizationId = generateId();
      const owner = await seedExpired('owner');
      const member = await seedUser('member', USER_STATUS.ACTIVE, 0);
      await seedExpired('expired');
      await harness.owner.db.organization.create({
        data: { id: organizationId, name: 'Shared', slug: 'shared' },
      });
      await harness.owner.db.member.createMany({
        data: [
          { organizationId, userId: owner, role: SYSTEM_ROLES.OWNER },
          { organizationId, userId: member, role: SYSTEM_ROLES.MEMBER },
        ],
      });

      expect(await purge()).toEqual({ purged: 1, retained: 1 });
      expect(await remaining()).toEqual(['member', 'owner']);
    },
  );

  it('stops at the maximum number of batches of one run', async () => {
    vi.stubEnv('USER_PURGE_BATCH_SIZE', '1');
    vi.stubEnv('USER_PURGE_MAX_BATCHES', '1');
    await seedExpired('first');
    await seedExpired('second');

    expect(await purge()).toEqual({ purged: 1, retained: 0 });
    expect(await remaining()).toEqual(['second']);
  });

  it('keeps a user who becomes active at the same time', async () => {
    const id = await seedExpired('returning');

    const result = await harness.loseRaceTo(
      () =>
        harness.owner
          .writeTarget()
          .user.update({ where: { id }, data: { status: USER_STATUS.ACTIVE } }),
      purge,
    );

    expect(result).toEqual({ purged: 0, retained: 1 });
    expect(await remaining()).toEqual(['returning']);
  });

  it('fails when the database refuses the deletion for another reason', async () => {
    await seedExpired('expired');
    await harness.owner.db.$executeRaw`REVOKE DELETE ON users FROM scheduler_user`;

    try {
      await expect(purge()).rejects.toThrow();
      expect(await remaining()).toEqual(['expired']);
    } finally {
      await harness.owner.db.$executeRaw`GRANT DELETE ON users TO scheduler_user`;
    }
  });
});
