import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18nService } from 'nestjs-i18n';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import { createAuthMutationTransactions } from './auth-mutation-transaction';
import { createBetterAuth } from './better-auth.config';
import type { OrganizationPolicy } from './auth-policies';

const permissivePolicy: OrganizationPolicy = {
  assertCanRead: () => Promise.resolve(),
  assertCanInvite: () => Promise.resolve(),
  assertCanChangeMemberRole: () => Promise.resolve(),
  assertCanRemoveMember: () => Promise.resolve(),
  assertCanCreateRole: () => Promise.resolve(),
  assertCanUpdateRole: () => Promise.resolve(),
  assertCanRetireRole: () => Promise.resolve(),
  assertCanAcceptInvitation: () => Promise.resolve(),
  serializeMemberRemoval: () => Promise.resolve(),
  assertCanDeleteAccount: () => Promise.resolve(),
  releaseMemberships: () => Promise.resolve(),
  refusalOf: () => undefined,
};

describe('Authentication mutation transactions (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    vi.stubEnv('DATABASE_URL', database.url);
    vi.stubEnv('DATABASE_REPLICA_URL', undefined);
    vi.stubEnv('DB_PASSWORD_FILE', undefined);
    vi.stubEnv('DATABASE_POOL_MIN', '0');
    vi.stubEnv('DATABASE_POOL_MAX', '2');
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });

  afterAll(async () => {
    try {
      await prisma?.onApplicationShutdown();
      await database?.drop();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  function verification(identifier: string, value = 'fixture') {
    return {
      identifier,
      value,
      expiresAt: new Date(Date.now() + 120_000),
    };
  }

  it('keeps writes isolated from the primary client until a successful response commits', async () => {
    const scope = createAuthMutationTransactions(prisma.db);
    const identifier = 'commit-success';
    const response = await scope.run(async () => {
      await scope.client.orm.public.Verification.create(verification(identifier));
      expect(
        (
          await prisma.db.orm.public.Verification.where({ identifier }).aggregate((rows) => ({
            total: rows.count(),
          }))
        ).total,
      ).toBe(0);
      return new Response(null, { status: 204 });
    });

    expect(response.status).toBe(204);
    expect(
      (
        await prisma.db.orm.public.Verification.where({ identifier }).aggregate((rows) => ({
          total: rows.count(),
        }))
      ).total,
    ).toBe(1);
  });

  it('rolls back a write when the operation throws', async () => {
    const scope = createAuthMutationTransactions(prisma.db);
    const identifier = 'rollback-throw';
    const failure = new Error('Cannot finish transaction');

    await expect(
      scope.run(async () => {
        await scope.client.orm.public.Verification.create(verification(identifier));
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(
      (
        await prisma.db.orm.public.Verification.where({ identifier }).aggregate((rows) => ({
          total: rows.count(),
        }))
      ).total,
    ).toBe(0);
  });

  it('returns a rejected response without staged cookies and rolls back its writes', async () => {
    const scope = createAuthMutationTransactions(prisma.db);
    const identifier = 'rollback-response';
    const response = await scope.run(async () => {
      await scope.client.orm.public.Verification.create(verification(identifier));
      return Response.json(
        { code: 'FIXTURE_FAILURE' },
        { status: 409, headers: { 'set-cookie': 'fixture=pending' } },
      );
    });

    expect(response.status).toBe(409);
    expect(response.headers.has('set-cookie')).toBe(false);
    await expect(response.json()).resolves.toEqual({ code: 'FIXTURE_FAILURE' });
    expect(
      (
        await prisma.db.orm.public.Verification.where({ identifier }).aggregate((rows) => ({
          total: rows.count(),
        }))
      ).total,
    ).toBe(0);
  });

  it('commits account deletion and token consumption before surfacing the direct callback redirect', async () => {
    const auth = createBetterAuth(prisma.db, { send: () => Promise.resolve() }, {} as I18nService, {
      session: {
        resolveOrganizationId: async (userId) => {
          const organization = await prisma.db.orm.public.Organization.create({
            name: 'Deletion Fixture',
            slug: 'deletion-' + userId,
          });
          return organization.id;
        },
      },
      organization: () => permissivePolicy,
    });
    const signUp = await auth.api.signUpEmail({
      body: {
        email: 'deletion-redirect@example.test',
        password: 'password1234',
        name: 'Deletion Redirect Fixture',
      },
      returnHeaders: true,
    });
    const cookie = signUp.headers
      .getSetCookie()
      .map((entry) => entry.split(';')[0])
      .join('; ');
    const id = signUp.response.user.id;
    const token = 'fixture-redirect-confirmation';
    const identifier = 'delete-account-' + token;
    await prisma.db.orm.public.Verification.create(verification(identifier, id));

    await expect(
      auth.api.deleteUserCallback({
        headers: new Headers({ cookie }),
        query: { token, callbackURL: '/signed-out' },
      }),
    ).rejects.toMatchObject({ statusCode: 302 });

    expect(
      (await prisma.db.orm.public.User.where({ id }).aggregate((rows) => ({ total: rows.count() })))
        .total,
    ).toBe(0);
    expect(
      (
        await prisma.db.orm.public.Verification.where({ identifier }).aggregate((rows) => ({
          total: rows.count(),
        }))
      ).total,
    ).toBe(0);
  });
});
