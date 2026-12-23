import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { ListMySessionsQuery, type ListMySessionsFilters } from './list-my-sessions';
import { PurgeExpiredSessionsCommand } from './purge-expired-sessions';
import { RevokeOtherSessionsCommand } from './revoke-other-sessions';
import { RevokeSessionCommand } from './revoke-session';
import { SessionsMaintenanceModule, SessionsModule } from './sessions.module';

const USER = generateId();
const OTHER_USER = generateId();
const DAY_MS = 86_400_000;

type Harness = ModuleHarness<PrismaService>;

async function seedUsers({ owner }: Harness): Promise<void> {
  await owner.db.user.createMany({
    data: [USER, OTHER_USER].map((id) => ({
      id,
      email: `${id}@test.local`,
      name: 'Member',
      updatedAt: new Date(),
    })),
  });
}

interface StoredSession {
  readonly userId?: string;
  readonly createdAt?: Date;
  readonly expiresAt?: Date;
}

async function seedSession({ owner }: Harness, values: StoredSession = {}): Promise<string> {
  const id = generateId();
  await owner.db.session.create({
    data: {
      id,
      token: `token-${id}`,
      userId: USER,
      ipAddress: '203.0.113.9',
      userAgent: 'curl/8',
      expiresAt: new Date(Date.now() + DAY_MS),
      updatedAt: new Date('2026-01-05'),
      ...values,
    },
  });
  return id;
}

async function storedSessions({ owner }: Harness): Promise<string[]> {
  const rows = await owner.db.session.findMany({ select: { id: true } });
  return rows.map(({ id }) => id).sort();
}

describe('sessions', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({ imports: [SessionsModule], prisma: PrismaService });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    await harness.reset();
    await seedUsers(harness);
  });

  const list = (current: string, filters: ListMySessionsFilters = {}, limit = 10) =>
    harness.query(new ListMySessionsQuery(USER, current, limit, filters));

  describe('list', () => {
    it('returns the active sessions of the caller without the token, newest first', async () => {
      const expiresAt = new Date(Date.now() + DAY_MS);
      const current = await seedSession(harness, { createdAt: new Date('2026-01-01'), expiresAt });
      const newer = await seedSession(harness, { createdAt: new Date('2026-01-02') });
      await seedSession(harness, { userId: OTHER_USER });
      await seedSession(harness, { expiresAt: new Date('2026-01-03') });

      expect(await list(current)).toEqual({
        data: [
          expect.objectContaining({ id: newer, current: false }),
          {
            id: current,
            ipAddress: '203.0.113.9',
            userAgent: 'curl/8',
            current: true,
            expiresAt,
            createdAt: new Date('2026-01-01'),
            updatedAt: new Date('2026-01-05'),
          },
        ],
        hasMore: false,
        lastCursor: expect.any(String),
      });
    });

    it('includes expired sessions on request', async () => {
      const expired = await seedSession(harness, { expiresAt: new Date('2026-01-03') });

      expect((await list(expired, { activeOnly: false })).data).toMatchObject([{ id: expired }]);
    });

    it('continues after the cursor when all sessions have the same time', async () => {
      const createdAt = new Date('2026-02-01');
      const ids = [
        await seedSession(harness, { createdAt }),
        await seedSession(harness, { createdAt }),
        await seedSession(harness, { createdAt }),
      ];

      const first = await list(ids[0], {}, 2);
      const second = await list(ids[0], { startingAfter: first.lastCursor ?? undefined }, 2);

      expect(first).toMatchObject({ hasMore: true, data: [{ id: ids[2] }, { id: ids[1] }] });
      expect(second).toMatchObject({ hasMore: false, data: [{ id: ids[0] }] });
    });

    it('rejects a malformed cursor', async () => {
      await expect(list(generateId(), { startingAfter: 'bad!' })).rejects.toMatchObject({
        kind: 'malformed',
      });
    });
  });

  describe('revoke', () => {
    it('deletes one session of the caller and answers not_found for a repeat', async () => {
      const revoked = await seedSession(harness);
      const kept = await seedSession(harness);

      await harness.execute(new RevokeSessionCommand(USER, revoked));

      expect(await storedSessions(harness)).toEqual([kept]);
      await expect(harness.execute(new RevokeSessionCommand(USER, revoked))).rejects.toMatchObject({
        kind: 'not_found',
      });
    });

    it('answers not_found for a session of another user and keeps it', async () => {
      const id = await seedSession(harness, { userId: OTHER_USER });

      await expect(harness.execute(new RevokeSessionCommand(USER, id))).rejects.toMatchObject({
        kind: 'not_found',
        code: 'session_not_found',
        violations: [{ path: 'id' }],
      });
      expect(await storedSessions(harness)).toEqual([id]);
    });

    it('deletes all other sessions of the caller only', async () => {
      const current = await seedSession(harness);
      await seedSession(harness);
      await seedSession(harness);
      const foreign = await seedSession(harness, { userId: OTHER_USER });

      const result = await harness.execute(new RevokeOtherSessionsCommand(USER, current));

      expect(result).toEqual({ revoked: 2 });
      expect(await storedSessions(harness)).toEqual([current, foreign].sort());
    });
  });
});

describe('sessions with a replica that is behind', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [SessionsModule],
      prisma: PrismaService,
      replica: 'stale',
    });
    await seedUsers(harness);
  });

  afterAll(() => harness?.close());

  it('lists the sessions of the primary, so a revoked device does not come back', async () => {
    const id = await seedSession(harness);

    const page = await harness.query(new ListMySessionsQuery(USER, id, 10));

    expect(page.data).toMatchObject([{ id }]);
  });
});

describe('session purge', () => {
  let harness: Harness;
  let withinGrace: string;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [SessionsMaintenanceModule],
      prisma: PrismaService,
      role: 'scheduler',
    });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    vi.stubEnv('SESSION_PURGE_GRACE_DAYS', '2');
    vi.stubEnv('SESSION_PURGE_BATCH_SIZE', '2');
    await harness.reset();
    await seedUsers(harness);
    const expiredDaysAgo = (days: number) =>
      seedSession(harness, { expiresAt: new Date(Date.now() - days * DAY_MS) });
    await Promise.all([5, 4, 3].map(expiredDaysAgo));
    withinGrace = await expiredDaysAgo(1);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const purge = () => harness.asSystem(() => harness.execute(new PurgeExpiredSessionsCommand()));

  it('continues past the first batch and keeps a session within its grace time', async () => {
    expect(await purge()).toBe(3);
    expect(await storedSessions(harness)).toEqual([withinGrace]);
  });

  it('stops at the maximum number of batches of one run', async () => {
    vi.stubEnv('SESSION_PURGE_MAX_BATCHES', '1');

    expect(await purge()).toBe(2);
    expect(await storedSessions(harness)).toHaveLength(2);
  });
});
