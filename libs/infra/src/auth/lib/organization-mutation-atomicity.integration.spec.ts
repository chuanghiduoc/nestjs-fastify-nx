import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import type { I18nService } from 'nestjs-i18n';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import type { OrganizationPolicy } from './auth-policies';
import { createBetterAuth, type BetterAuthInstance } from './better-auth.config';

const ORIGIN = 'http://localhost:3000';
const accept = () => Promise.resolve();

const permissivePolicy: OrganizationPolicy = {
  assertCanRead: accept,
  assertCanInvite: accept,
  assertCanChangeMemberRole: accept,
  assertCanRemoveMember: accept,
  assertCanCreateRole: accept,
  assertCanUpdateRole: accept,
  assertCanRetireRole: accept,
  assertCanAcceptInvitation: accept,
  serializeMemberRemoval: accept,
  assertCanDeleteAccount: accept,
  releaseMemberships: accept,
  refusalOf: () => undefined,
};

const FAILURE_SWITCH = `
  CREATE TABLE fixture_failures (table_name TEXT, operation TEXT);
  CREATE FUNCTION fixture_fail() RETURNS TRIGGER LANGUAGE plpgsql AS $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM fixture_failures WHERE table_name = TG_TABLE_NAME AND operation = TG_OP
    ) THEN
      RAISE EXCEPTION 'fixture failure';
    END IF;
    RETURN COALESCE(NEW, OLD);
  END $$;
  CREATE TRIGGER a_fixture BEFORE INSERT ON members FOR EACH ROW EXECUTE FUNCTION fixture_fail();
  CREATE TRIGGER a_fixture BEFORE DELETE ON organizations FOR EACH ROW EXECUTE FUNCTION fixture_fail();
  CREATE TRIGGER a_fixture BEFORE DELETE ON team_members FOR EACH ROW EXECUTE FUNCTION fixture_fail();
  CREATE TRIGGER a_fixture BEFORE DELETE ON teams FOR EACH ROW EXECUTE FUNCTION fixture_fail();
`;

const STORED_STATE = `
  SELECT (SELECT count(*) FROM organizations) AS organizations,
         (SELECT count(*) FROM members) AS members,
         (SELECT count(*) FROM invitations) AS invitations,
         (SELECT count(*) FROM teams) AS teams,
         (SELECT count(*) FROM team_members) AS team_members,
         (SELECT count(*) FROM api_keys WHERE "revokedAt" IS NULL) AS active_api_keys,
         (SELECT count(*) FROM outbox_events) AS events
`;

interface Scene {
  readonly organizationId: string;
  readonly memberId: string;
  readonly teamId: string;
}

interface Mutation {
  readonly path: string;
  readonly endpoint:
    | 'createOrganization'
    | 'deleteOrganization'
    | 'leaveOrganization'
    | 'removeMember'
    | 'removeTeam';
  readonly caller: 'owner' | 'colleague';
  readonly failsOn: readonly [table: string, operation: 'DELETE' | 'INSERT'];
  body(scene: Scene): Record<string, string>;
}

const MUTATIONS: readonly Mutation[] = [
  {
    path: 'create',
    endpoint: 'createOrganization',
    caller: 'owner',
    failsOn: ['members', 'INSERT'],
    body: ({ organizationId }) => ({ name: 'Created', slug: `created-${organizationId}` }),
  },
  {
    path: 'delete',
    endpoint: 'deleteOrganization',
    caller: 'owner',
    failsOn: ['organizations', 'DELETE'],
    body: ({ organizationId }) => ({ organizationId }),
  },
  {
    path: 'remove-member',
    endpoint: 'removeMember',
    caller: 'owner',
    failsOn: ['team_members', 'DELETE'],
    body: ({ organizationId, memberId }) => ({ organizationId, memberIdOrEmail: memberId }),
  },
  {
    path: 'leave',
    endpoint: 'leaveOrganization',
    caller: 'colleague',
    failsOn: ['team_members', 'DELETE'],
    body: ({ organizationId }) => ({ organizationId }),
  },
  {
    path: 'remove-team',
    endpoint: 'removeTeam',
    caller: 'owner',
    failsOn: ['teams', 'DELETE'],
    body: ({ organizationId, teamId }) => ({ organizationId, teamId }),
  },
];

describe('Organization mutations are atomic (integration)', () => {
  let database: TestDatabase;
  let admin: Client;
  let prisma: PrismaService;
  let auth: BetterAuthInstance;
  let owner: { id: string; cookie: string };
  let colleague: { id: string; cookie: string };

  async function signUp(name: string) {
    const { headers, response } = await auth.api.signUpEmail({
      body: { email: `${name}@example.test`, password: 'password1234', name },
      returnHeaders: true,
    });
    const cookie = headers
      .getSetCookie()
      .map((entry) => entry.split(';')[0])
      .join('; ');
    return { id: response.user.id, cookie };
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    admin = new Client({ connectionString: database.url });
    await admin.connect();
    await admin.query(FAILURE_SWITCH);
    vi.stubEnv('DATABASE_URL', database.url);
    vi.stubEnv('DATABASE_REPLICA_URL', undefined);
    vi.stubEnv('DB_PASSWORD_FILE', undefined);
    vi.stubEnv('DATABASE_POOL_MIN', '0');
    vi.stubEnv('DATABASE_POOL_MAX', '2');
    vi.stubEnv('BETTER_AUTH_URL', ORIGIN);
    prisma = new PrismaService();
    await prisma.onModuleInit();
    const home = await prisma.db.orm.public.Organization.create({ name: 'Home', slug: 'home' });
    auth = createBetterAuth(prisma.db, { send: accept }, {} as I18nService, {
      session: { resolveOrganizationId: () => Promise.resolve(home.id) },
      organization: () => permissivePolicy,
    });
    owner = await signUp('owner');
    colleague = await signUp('colleague');
  });

  afterAll(async () => {
    try {
      await prisma?.onApplicationShutdown();
      await admin?.end();
      await database?.drop();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  async function arrange(): Promise<Scene> {
    const { id: organizationId } = await prisma.db.orm.public.Organization.create({
      name: 'Fixture',
      slug: randomUUID(),
    });
    await prisma.db.orm.public.Member.create({ organizationId, userId: owner.id, role: 'owner' });
    const member = await prisma.db.orm.public.Member.create({
      organizationId,
      userId: colleague.id,
      role: 'member',
    });
    const team = await prisma.db.orm.public.Team.create({
      organizationId,
      name: 'First',
      memberCount: 1,
    });
    await prisma.db.orm.public.Team.create({ organizationId, name: 'Second' });
    await prisma.db.orm.public.TeamMember.create({ teamId: team.id, userId: colleague.id });
    await prisma.db.orm.public.Invitation.create({
      organizationId,
      inviterId: owner.id,
      email: 'invitee@example.test',
      role: 'member',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await prisma.db.orm.public.ApiKey.create({
      organizationId,
      createdById: owner.id,
      name: 'Fixture',
      prefix: 'fixture',
      keyHash: randomUUID(),
      scopes: [],
    });
    return { organizationId, memberId: member.id, teamId: team.id };
  }

  async function storedState(): Promise<unknown> {
    return (await admin.query(STORED_STATE)).rows[0];
  }

  async function whileFailing(
    [table, operation]: Mutation['failsOn'],
    work: () => Promise<number>,
  ) {
    await admin.query('INSERT INTO fixture_failures VALUES ($1, $2)', [table, operation]);
    try {
      return await work();
    } finally {
      await admin.query('DELETE FROM fixture_failures');
    }
  }

  function headersOf({ caller }: Mutation): Headers {
    const { cookie } = caller === 'owner' ? owner : colleague;
    return new Headers({ cookie, origin: ORIGIN, 'content-type': 'application/json' });
  }

  async function sendRequest(mutation: Mutation, scene: Scene): Promise<number> {
    const response = await auth.handler(
      new Request(`${ORIGIN}/api/auth/organization/${mutation.path}`, {
        method: 'POST',
        headers: headersOf(mutation),
        body: JSON.stringify(mutation.body(scene)),
      }),
    );
    return response.status;
  }

  async function callEndpoint(mutation: Mutation, scene: Scene): Promise<number> {
    const endpoint = auth.api[mutation.endpoint] as unknown as (input: {
      headers: Headers;
      body: Record<string, string>;
    }) => Promise<unknown>;
    return endpoint({ headers: headersOf(mutation), body: mutation.body(scene) }).then(
      () => 200,
      () => 500,
    );
  }

  const entries = [
    { entry: 'request', send: sendRequest },
    { entry: 'server call', send: callEndpoint },
  ].flatMap(({ entry, send }) => MUTATIONS.map((mutation) => ({ entry, send, mutation })));

  it.each(entries)(
    'keeps the state of a failed $mutation.path $entry, and a retry succeeds',
    async ({ send, mutation }) => {
      const scene = await arrange();
      const before = await storedState();

      const failed = await whileFailing(mutation.failsOn, () => send(mutation, scene));

      expect(failed).toBe(500);
      expect(await storedState()).toEqual(before);
      expect(await send(mutation, scene)).toBe(200);
    },
  );
});
