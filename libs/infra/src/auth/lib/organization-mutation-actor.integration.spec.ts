import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import {
  AUTH_TEST_ORIGIN,
  authTestHeaders,
  createAuthTestInstance,
  type AuthTestInstance,
  type SignedInAccount,
} from '../testing/auth-test-instance';

const INVITEE_EMAIL = 'invitee@example.test';
const ROLE = 'auditor';

interface Scene {
  readonly organizationId: string;
  readonly memberId: string;
  readonly inviteeId: string;
  readonly teamId: string;
  readonly invitationId: string;
}

interface Mutation {
  readonly endpoint: string;
  readonly path?: string;
  readonly caller: 'owner' | 'colleague' | 'invitee';
  readonly reports: readonly string[];
  body(scene: Scene): Record<string, unknown>;
}

const MUTATIONS: readonly Mutation[] = [
  {
    endpoint: 'createOrganization',
    path: 'create',
    caller: 'owner',
    reports: ['created', 'member_added', 'team_created'],
    body: () => ({ name: 'Created', slug: randomUUID() }),
  },
  {
    endpoint: 'acceptInvitation',
    path: 'accept-invitation',
    caller: 'invitee',
    reports: ['member_added'],
    body: ({ invitationId }) => ({ invitationId }),
  },
  {
    endpoint: 'createInvitation',
    path: 'invite-member',
    caller: 'owner',
    reports: ['invitation_canceled'],
    body: ({ organizationId }) => ({
      organizationId,
      email: INVITEE_EMAIL,
      role: 'member',
      resend: true,
    }),
  },
  {
    endpoint: 'cancelInvitation',
    caller: 'owner',
    reports: ['invitation_canceled'],
    body: ({ invitationId }) => ({ invitationId }),
  },
  {
    endpoint: 'addMember',
    caller: 'owner',
    reports: ['member_added'],
    body: ({ organizationId, inviteeId }) => ({
      organizationId,
      userId: inviteeId,
      role: 'member',
    }),
  },
  {
    endpoint: 'updateMemberRole',
    path: 'update-member-role',
    caller: 'owner',
    reports: ['member_role_updated'],
    body: ({ organizationId, memberId }) => ({ organizationId, memberId, role: 'admin' }),
  },
  {
    endpoint: 'removeMember',
    path: 'remove-member',
    caller: 'owner',
    reports: ['member_removed'],
    body: ({ organizationId, memberId }) => ({ organizationId, memberIdOrEmail: memberId }),
  },
  {
    endpoint: 'leaveOrganization',
    path: 'leave',
    caller: 'colleague',
    reports: ['member_removed'],
    body: ({ organizationId }) => ({ organizationId }),
  },
  {
    endpoint: 'createOrgRole',
    path: 'create-role',
    caller: 'owner',
    reports: ['role_changed'],
    body: ({ organizationId }) => ({
      organizationId,
      role: 'reader',
      permission: { file: ['read'] },
    }),
  },
  {
    endpoint: 'updateOrgRole',
    path: 'update-role',
    caller: 'owner',
    reports: ['role_changed'],
    body: ({ organizationId }) => ({
      organizationId,
      roleName: ROLE,
      data: { permission: { file: ['read'] } },
    }),
  },
  {
    endpoint: 'deleteOrgRole',
    path: 'delete-role',
    caller: 'owner',
    reports: ['role_changed'],
    body: ({ organizationId }) => ({ organizationId, roleName: ROLE }),
  },
  {
    endpoint: 'createTeam',
    path: 'create-team',
    caller: 'owner',
    reports: ['team_created'],
    body: ({ organizationId }) => ({ organizationId, name: 'Third' }),
  },
  {
    endpoint: 'updateTeam',
    path: 'update-team',
    caller: 'owner',
    reports: ['team_renamed'],
    body: ({ organizationId, teamId }) => ({ teamId, data: { organizationId, name: 'Renamed' } }),
  },
  {
    endpoint: 'removeTeam',
    path: 'remove-team',
    caller: 'owner',
    reports: ['team_deleted'],
    body: ({ organizationId, teamId }) => ({ organizationId, teamId }),
  },
];

const reportedBy = (actorId: string | undefined, name: string) => `${name} by ${actorId}`;

describe('The actor of the events of an organization mutation (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let instance: AuthTestInstance;
  let homeId: string;
  let accounts: Record<Mutation['caller'], SignedInAccount>;

  async function signUpVerified(email: string): Promise<SignedInAccount> {
    const account = await instance.signUp(email);
    await prisma.db.orm.public.User.where({ id: account.userId }).updateFirst({
      emailVerified: true,
    });
    return account;
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    vi.stubEnv('DATABASE_URL', database.url);
    vi.stubEnv('DATABASE_REPLICA_URL', undefined);
    vi.stubEnv('DB_PASSWORD_FILE', undefined);
    vi.stubEnv('DATABASE_POOL_MIN', '0');
    vi.stubEnv('DATABASE_POOL_MAX', '1');
    vi.stubEnv('BETTER_AUTH_URL', AUTH_TEST_ORIGIN);
    prisma = new PrismaService();
    await prisma.onModuleInit();
    const home = await prisma.db.orm.public.Organization.create({ name: 'Home', slug: 'home' });
    homeId = home.id;
    instance = createAuthTestInstance(prisma.db, home, { send: () => Promise.resolve() });
    accounts = {
      owner: await signUpVerified('owner@example.test'),
      colleague: await signUpVerified('colleague@example.test'),
      invitee: await signUpVerified(INVITEE_EMAIL),
    };
  });

  afterAll(async () => {
    try {
      await prisma?.onApplicationShutdown();
      await database?.drop();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  async function arrange(): Promise<Scene> {
    const { orm } = prisma.db;
    const { id: organizationId } = await orm.public.Organization.create({
      name: 'Fixture',
      slug: randomUUID(),
    });
    await orm.public.Member.create({
      organizationId,
      userId: accounts.owner.userId,
      role: 'owner',
    });
    const member = await orm.public.Member.create({
      organizationId,
      userId: accounts.colleague.userId,
      role: 'member',
    });
    const team = await orm.public.Team.create({ organizationId, name: 'First' });
    await orm.public.Team.create({ organizationId, name: 'Second' });
    await orm.public.OrganizationRole.create({
      organizationId,
      role: ROLE,
      permission: '{"audit_log":["read"]}',
    });
    const invitation = await orm.public.Invitation.create({
      organizationId,
      inviterId: accounts.owner.userId,
      email: INVITEE_EMAIL,
      role: 'member',
      expiresAt: new Date(Date.now() + 60_000),
    });
    return {
      organizationId,
      memberId: member.id,
      inviteeId: accounts.invitee.userId,
      teamId: team.id,
      invitationId: invitation.id,
    };
  }

  async function takeReportedActors(): Promise<ReadonlySet<string>> {
    const rows = await prisma.db.orm.public.OutboxEvent.where((row) =>
      row.eventType.like('organizations.%'),
    ).all();
    await prisma.db.orm.public.OutboxEvent.where((row) =>
      row.eventType.like('organizations.%'),
    ).deleteAndCount();
    return new Set(
      rows.map(({ eventType, payload }) => {
        const { actorId } = (payload as { payload: { actorId?: string } }).payload;
        return reportedBy(actorId, eventType.replace('organizations.', ''));
      }),
    );
  }

  function headersOf({ caller }: Mutation): Headers {
    const headers = authTestHeaders(AUTH_TEST_ORIGIN, accounts[caller].cookie);
    headers.set('content-type', 'application/json');
    return headers;
  }

  async function sendRequest(mutation: Mutation, scene: Scene): Promise<void> {
    const response = await instance.auth.handler(
      new Request(`${AUTH_TEST_ORIGIN}/api/auth/organization/${mutation.path}`, {
        method: 'POST',
        headers: headersOf(mutation),
        body: JSON.stringify(mutation.body(scene)),
      }),
    );
    expect(response.status, await response.text()).toBe(200);
  }

  async function callEndpoint(mutation: Mutation, scene: Scene): Promise<void> {
    const endpoint = Reflect.get(instance.auth.api, mutation.endpoint) as (input: {
      headers: Headers;
      body: Record<string, unknown>;
    }) => Promise<unknown>;
    await endpoint({ headers: headersOf(mutation), body: mutation.body(scene) });
  }

  const entries = [
    ...MUTATIONS.filter(({ path }) => path).map((mutation) => ({
      entry: 'request',
      send: sendRequest,
      mutation,
    })),
    ...MUTATIONS.map((mutation) => ({ entry: 'server call', send: callEndpoint, mutation })),
  ];

  it.each(entries)(
    'is the caller of $mutation.endpoint by $entry, and only for that mutation',
    async ({ send, mutation }) => {
      const scene = await arrange();
      const arranged = await takeReportedActors();

      await send(mutation, scene);

      const { userId } = accounts[mutation.caller];
      expect(arranged).toEqual(
        new Set(
          ['created', 'member_added', 'team_created', 'role_changed'].map((name) =>
            reportedBy(undefined, name),
          ),
        ),
      );
      expect(await takeReportedActors()).toEqual(
        new Set(mutation.reports.map((name) => reportedBy(userId, name))),
      );
    },
  );

  it.each([
    {
      entry: 'the mailed link',
      send: (token: string, headers: Headers) =>
        instance.auth.handler(
          new Request(`${AUTH_TEST_ORIGIN}/api/auth/delete-user/callback?token=${token}`, {
            headers,
          }),
        ),
    },
    {
      entry: 'the token in the body',
      send: (token: string, headers: Headers) =>
        instance.auth.handler(
          new Request(`${AUTH_TEST_ORIGIN}/api/auth/delete-user`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ token }),
          }),
        ),
    },
  ])('is the user who deletes the account with $entry', async ({ send }) => {
    const email = `${randomUUID()}@example.test`;
    const { userId } = await signUpVerified(email);
    await prisma.db.orm.public.Member.create({
      organizationId: homeId,
      userId,
      role: 'member',
    });
    const { cookie } = await instance.signIn(email);
    const token = randomUUID();
    await prisma.db.orm.public.Verification.create({
      identifier: `delete-account-${token}`,
      value: userId,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await takeReportedActors();
    const headers = authTestHeaders(AUTH_TEST_ORIGIN, cookie);
    headers.set('content-type', 'application/json');

    const response = await send(token, headers);

    expect(response.status, await response.text()).toBe(200);
    expect(await takeReportedActors()).toEqual(new Set([reportedBy(userId, 'member_removed')]));
  });
});
