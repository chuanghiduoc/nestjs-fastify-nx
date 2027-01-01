import { AsyncLocalStorage } from 'node:async_hooks';
import { ClsService, type ClsStore } from 'nestjs-cls';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { REQUEST_CONTEXT_KEYS, type RequestContextStore } from '@nestjs-fastify-nx/core';
import { generateId } from '@nestjs-fastify-nx/shared';
import {
  apiRoleUrl,
  createMigratedTestDatabase,
  type TestDatabase,
} from '@nestjs-fastify-nx/testing';
import { PrismaService } from './prisma.service';

const FIRST_USER = generateId();
const SECOND_USER = generateId();

describe('The actor of a transaction', () => {
  let database: TestDatabase;
  let cls: ClsService<RequestContextStore>;
  let organizationId: string;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    vi.stubEnv('DATABASE_URL', apiRoleUrl(database.url));
    vi.stubEnv('DATABASE_REPLICA_URL', '');
    vi.stubEnv('DATABASE_POOL_MIN', '0');
    cls = new ClsService<RequestContextStore>(new AsyncLocalStorage<ClsStore>() as never);
  });

  afterAll(async () => {
    await database?.drop();
    vi.unstubAllEnvs();
  });

  async function withPoolOf<R>(size: number, run: (prisma: PrismaService) => Promise<R>) {
    vi.stubEnv('DATABASE_POOL_MAX', String(size));
    const prisma = new PrismaService(cls);
    await prisma.onModuleInit();
    try {
      return await run(prisma);
    } finally {
      await prisma.onApplicationShutdown();
    }
  }

  beforeEach(async () => {
    organizationId = await withPoolOf(1, async ({ db }) => {
      const { id } = await db.orm.public.Organization.create({ name: 'Acme', slug: generateId() });
      return id;
    });
  });

  const requestOf = <R>(userId: string | undefined, run: () => Promise<R>) =>
    cls.run(() => {
      if (userId !== undefined) cls.set(REQUEST_CONTEXT_KEYS.userId, userId);
      return run();
    });

  const createTeam = (prisma: PrismaService, name: string) =>
    prisma.writeTarget().orm.public.Team.create({ organizationId, name });

  async function reportedTeams(prisma: PrismaService): Promise<Record<string, unknown>> {
    const rows = await prisma.db.orm.public.OutboxEvent.where({
      organizationId,
      eventType: 'organizations.team_created',
    }).all();
    return Object.fromEntries(
      rows.map(({ payload }) => {
        const { name, actorId } = (payload as { payload: { name: string; actorId?: string } })
          .payload;
        return [name, actorId];
      }),
    );
  }

  it('does not stay on the connection for the next request', async () => {
    await withPoolOf(1, async (prisma) => {
      await requestOf(FIRST_USER, () => prisma.transaction(() => createTeam(prisma, 'first')));
      await requestOf(undefined, () => prisma.transaction(() => createTeam(prisma, 'no user')));
      await requestOf(FIRST_USER, () => createTeam(prisma, 'no transaction'));
      await requestOf(SECOND_USER, () => prisma.transaction(() => createTeam(prisma, 'second')));

      expect(await reportedTeams(prisma)).toEqual({
        first: FIRST_USER,
        'no user': undefined,
        'no transaction': undefined,
        second: SECOND_USER,
      });
    });
  });

  it('belongs to one of two requests that run at the same time', async () => {
    await withPoolOf(2, async (prisma) => {
      const { promise: bothOpen, resolve: open } = Promise.withResolvers<void>();
      let waiting = 2;
      const createWhenBothAreOpen = (userId: string, name: string) =>
        requestOf(userId, () =>
          prisma.transaction(async () => {
            waiting -= 1;
            if (waiting === 0) open();
            await bothOpen;
            await createTeam(prisma, name);
          }),
        );

      await Promise.all([
        createWhenBothAreOpen(FIRST_USER, 'first'),
        createWhenBothAreOpen(SECOND_USER, 'second'),
      ]);

      expect(await reportedTeams(prisma)).toEqual({ first: FIRST_USER, second: SECOND_USER });
    });
  });

  it.each(['', 'not-a-uuid', `${FIRST_USER}x`])(
    'is absent and the write succeeds when the value is "%s"',
    async (userId) => {
      await withPoolOf(1, async (prisma) => {
        await requestOf(userId, () => prisma.transaction(() => createTeam(prisma, 'kept')));

        expect(await reportedTeams(prisma)).toEqual({ kept: undefined });
      });
    },
  );
});
