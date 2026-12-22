import rule from './prisma-client-access.mjs';
import { fixtureFile, typedRuleTester } from './__fixtures__/typed-rule-tester.mjs';

const MODULE_FILE = fixtureFile('libs/modules/src/feature-flags/sample.ts');
const DATABASE_FILE = fixtureFile('libs/infra/src/database/sample.ts');
const AUTH_FILE = fixtureFile('libs/infra/src/auth/sample.ts');

function repository(body: string): string {
  return `import type { TransactionClient } from '../../../../generated/prisma/client';
import type { PrismaService } from '../../../../ports';
declare function createBetterAuth(client: unknown): unknown;
declare function connect(client: unknown): unknown;
export class Repository {
  constructor(private readonly database: PrismaService) {}
  private get client(): TransactionClient {
    return this.database.writeTarget();
  }
  helper(client: TransactionClient): unknown {
    return client;
  }
  run(): unknown {
    void createBetterAuth;
    void connect;
    ${body}
  }
}
`;
}

const raw = [{ messageId: 'rawClient' }];
const unscoped = [{ messageId: 'unscopedTenantTable' }];

typedRuleTester().run('libs-groups/prisma-client-access', rule, {
  valid: [
    {
      name: 'the active transaction',
      code: repository('return this.database.writeTarget().user.findMany();'),
      filename: MODULE_FILE,
    },
    {
      name: 'the raw client in the folder that owns it',
      code: repository('return this.database.db.user.findMany();'),
      filename: DATABASE_FILE,
    },
    {
      name: 'the raw client handed to Better Auth',
      code: repository('return createBetterAuth(this.database.db);'),
      filename: AUTH_FILE,
    },
    {
      name: 'a db property that is not a Prisma client',
      code: repository('const redis = { db: 1 }; return redis.db;'),
      filename: MODULE_FILE,
    },
    {
      name: 'a tenant table in a tenant scope',
      code: repository(
        'return this.database.runTenantScoped((client) => client.featureFlag.findMany(), { readOnly: true });',
      ),
      filename: MODULE_FILE,
    },
    {
      name: 'raw SQL on a tenant table in a tenant scope',
      code: repository(
        'return this.database.runTenantScoped((client) => client.$queryRaw`SELECT 1 FROM "feature_flags"`, { readOnly: true });',
      ),
      filename: MODULE_FILE,
    },
    {
      name: 'a tenant table in a required tenant context',
      code: repository(
        'return this.database.withTenantContext((client) => client.featureFlag.findMany());',
      ),
      filename: MODULE_FILE,
    },
    {
      name: 'a relation into a tenant table in a tenant scope',
      code: repository(
        'return this.database.runTenantScoped((client) => client.organization.findMany({ include: { featureFlags: true } }), { readOnly: true });',
      ),
      filename: MODULE_FILE,
    },
    {
      name: 'a relation into a tenant table that the query does not select',
      code: repository(
        'return this.client.organization.findMany({ include: { featureFlags: false, _count: false } });',
      ),
      filename: MODULE_FILE,
    },
    {
      name: 'a tenant table through a constant that holds the client of a tenant scope',
      code: repository(
        'return this.database.runTenantScoped((client) => { const scoped = client; const { featureFlag } = scoped; return Promise.all([featureFlag.findMany(), scoped.organization.findMany({ include: { featureFlags: true } })]); }, { readOnly: true });',
      ),
      filename: MODULE_FILE,
    },
    {
      name: 'a relation into a table without row-level security',
      code: repository('return this.client.organization.findMany({ include: { members: true } });'),
      filename: MODULE_FILE,
    },
    {
      name: 'a tenant table taken by destructuring from the client of a tenant scope',
      code: repository(
        'return this.database.runTenantScoped((client) => { const { featureFlag } = client; return featureFlag.findMany(); }, { readOnly: true });',
      ),
      filename: MODULE_FILE,
    },
    {
      name: 'a tenant table taken in the parameter of a tenant scope',
      code: repository(
        'return this.database.runTenantScoped(({ featureFlag }) => featureFlag.findMany(), { readOnly: true });',
      ),
      filename: MODULE_FILE,
    },
    {
      name: 'a property with the name of a tenant table',
      code: repository("const scopes = { featureFlag: 'read' }; return scopes.featureFlag;"),
      filename: MODULE_FILE,
    },
  ],
  invalid: [
    {
      name: 'the raw client under another service name',
      code: repository('return this.database.db.user.findMany();'),
      filename: MODULE_FILE,
      errors: raw,
    },
    {
      name: 'the raw replica client',
      code: repository('return this.database.dbRead.user.findMany();'),
      filename: MODULE_FILE,
      errors: raw,
    },
    {
      name: 'the raw client kept in a variable',
      code: repository('const { db } = this.database; return db.user.findMany();'),
      filename: MODULE_FILE,
      errors: raw,
    },
    {
      name: 'the raw client passed to a function',
      code: repository('return connect(this.database.db);'),
      filename: MODULE_FILE,
      errors: raw,
    },
    {
      name: 'a tenant table through writeTarget',
      code: repository('return this.database.writeTarget().featureFlag.findMany();'),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a tenant table through a client kept in a variable',
      code: repository(
        'const client = this.database.readTarget(); return client.featureFlag.findMany();',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a tenant table through a getter',
      code: repository('return this.client.featureFlag.findMany();'),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a tenant table in a transaction that names no tenant',
      code: repository(
        'return this.database.transaction((client) => client.featureFlag.findMany());',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a relation into a tenant table through include',
      code: repository(
        'return this.client.organization.findMany({ include: { featureFlags: true } });',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a relation into a tenant table through select',
      code: repository(
        'return this.client.organization.findMany({ select: { featureFlags: { select: { id: true } } } });',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a relation into a tenant table through a filter',
      code: repository(
        'return this.client.organization.findMany({ where: { featureFlags: { some: {} } } });',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a relation into a tenant table through a nested write',
      code: repository(
        "return this.client.organization.update({ where: { id: '1' }, data: { featureFlags: { deleteMany: {} } } });",
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a relation into a tenant table through a count',
      code: repository(
        'return this.client.organization.findMany({ include: { _count: { select: { featureFlags: true } } } });',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a relation into a tenant table through a count of every relation',
      code: repository('return this.client.organization.findMany({ include: { _count: true } });'),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a relation into a tenant table through an alias of a client without a tenant scope',
      code: repository(
        'const alias = this.client; return alias.organization.findMany({ include: { featureFlags: true } });',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a relation into a tenant table below another relation',
      code: repository(
        'return this.client.member.findMany({ include: { organization: { include: { featureFlags: true } } } });',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a value that can hold a relation into a tenant table',
      code: repository(
        'const find = (include: { featureFlags?: boolean }) => this.client.organization.findMany({ include }); return find({});',
      ),
      filename: MODULE_FILE,
      errors: [{ messageId: 'unresolvedTenantQuery' }],
    },
    {
      name: 'a relation into a tenant table kept in a constant',
      code: repository(
        'const withFlags = { featureFlags: true }; return this.client.organization.findMany({ include: withFlags });',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a tenant table taken from the client by destructuring',
      code: repository('const { featureFlag } = this.client; return featureFlag.findMany();'),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'a tenant table taken in the parameter of a transaction that names no tenant',
      code: repository(
        'return this.database.transaction(({ featureFlag }) => featureFlag.findMany());',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
    {
      name: 'raw SQL on a tenant table outside a tenant scope',
      code: repository(
        'return this.database.writeTarget().$executeRaw`DELETE FROM "feature_flags"`;',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
  ],
});
