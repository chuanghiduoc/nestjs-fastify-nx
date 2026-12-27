import rule from './prisma-client-access.mjs';
import { fixtureFile, typedRuleTester } from './__fixtures__/typed-rule-tester.mjs';

const MODULE_FILE = fixtureFile('libs/modules/src/feature-flags/sample.ts');
const DATABASE_FILE = fixtureFile('libs/infra/src/database/sample.ts');
const AUTH_FILE = fixtureFile('libs/infra/src/auth/sample.ts');

function repository(body: string): string {
  return `import type { DatabaseQueries, ModelFields } from '@fixture/database';
import type { PrismaService } from '../../../../ports';
declare function createBetterAuth(client: unknown): unknown;
declare function connect(client: unknown): unknown;
export type Organization = ModelFields<'Organization'>;
export class Repository {
  constructor(private readonly database: PrismaService) {}
  private get client(): DatabaseQueries {
    return this.database.writeTarget();
  }
  run(): unknown {
    void [createBetterAuth, connect, this.client];
    ${body}
  }
}
`;
}

const scoped = (parameter: string, body: string) =>
  `return this.database.runTenantScoped((${parameter}) => ${body}, { readOnly: true });`;

const VALID: [name: string, body: string, filename?: string][] = [
  ['the active transaction', 'return this.database.writeTarget().orm.public.User.all();'],
  ['the raw client in its folder', 'return this.database.db.orm.public.User.all();', DATABASE_FILE],
  ['the raw client handed to Better Auth', 'return createBetterAuth(this.database.db);', AUTH_FILE],
  ['a db property of another object', 'const redis = { db: 1 }; return redis.db;'],
  ['a tenant table in a tenant scope', scoped('client', 'client.orm.public.FeatureFlag.all()')],
  [
    'a tenant table in a required tenant context',
    'return this.database.withTenantContext(({ orm }) => orm.public.FeatureFlag.all());',
  ],
  [
    'raw SQL in a tenant scope',
    scoped(
      'client',
      'client.query(client.raw.sql`SELECT 1 AS one FROM "feature_flags"`.returnsRow({ one: \'pg/int4@1\' }).build())',
    ),
  ],
  [
    'the SQL builder in a tenant scope',
    scoped('client', "client.query(client.sql.public.feature_flags.select('id').build())"),
  ],
  [
    'a relation in a tenant scope',
    scoped('{ orm }', "orm.public.Organization.include('featureFlags').all()"),
  ],
  [
    'a filter on a relation in a tenant scope',
    scoped('{ orm }', 'orm.public.Organization.where((row) => row.featureFlags.some()).all()'),
  ],
  [
    'a constant that holds the scoped client',
    scoped(
      'client',
      '{ const { orm } = client; const flags = orm.public; return flags.FeatureFlag.all(); }',
    ),
  ],
  [
    'a relation into a table without row-level security',
    "return this.client.orm.public.Organization.include('members').all();",
  ],
  [
    'a property with the name of a model',
    "const names = { FeatureFlag: 'x' }; return names.FeatureFlag;",
  ],
];

const RAW_CLIENT: [name: string, body: string][] = [
  ['the raw client', 'return this.database.db.orm.public.User.all();'],
  ['the raw replica client', 'return this.database.dbRead.orm.public.User.all();'],
  [
    'the raw client kept in a variable',
    'const { db } = this.database; return db.orm.public.User.all();',
  ],
  ['the raw client passed to a function', 'return connect(this.database.db);'],
];

const UNSCOPED: [name: string, body: string][] = [
  ['writeTarget()', 'return this.database.writeTarget().orm.public.FeatureFlag.all();'],
  [
    'a variable',
    'const client = this.database.readTarget(); return client.orm.public.FeatureFlag.all();',
  ],
  ['a getter', 'return this.client.orm.public.FeatureFlag.all();'],
  ['destructuring', 'const { FeatureFlag } = this.client.orm.public; return FeatureFlag.all();'],
  [
    'a transaction that names no tenant',
    'return this.database.transaction((client) => client.orm.public.FeatureFlag.all());',
  ],
  [
    'the parameter of a transaction that names no tenant',
    'return this.database.transaction(({ orm }) => orm.public.FeatureFlag.all());',
  ],
  ['an include', "return this.client.orm.public.Organization.include('featureFlags').all();"],
  [
    'an include below another relation',
    "return this.client.orm.public.Member.include('organization', (organization) => organization.include('featureFlags')).all();",
  ],
  [
    'a filter on a relation',
    'return this.client.orm.public.Organization.where((row) => row.featureFlags.some()).all();',
  ],
  ['a condition outside a query', 'return (row: Organization) => row.featureFlags.some();'],
  [
    'a nested write',
    "return this.client.orm.public.Organization.where({ id: '1' }).updateFirst({ featureFlags: (flags) => flags.connect([]) });",
  ],
  ['the SQL builder', 'return this.client.sql.public.feature_flags.delete().build();'],
  ['raw SQL', 'return this.client.raw.sql`DELETE FROM "feature_flags"`.affectedCount().build();'],
];

typedRuleTester().run('libs-groups/prisma-client-access', rule, {
  valid: VALID.map(([name, body, filename = MODULE_FILE]) => ({
    name,
    code: repository(body),
    filename,
  })),
  invalid: [
    ...RAW_CLIENT.map(([name, body]) => ({
      name,
      code: repository(body),
      filename: MODULE_FILE,
      errors: [{ messageId: 'rawClient' }],
    })),
    ...UNSCOPED.map(([name, body]) => ({
      name: `a tenant table through ${name}`,
      code: repository(body),
      filename: MODULE_FILE,
      errors: [{ messageId: 'unscopedTenantTable' }],
    })),
  ],
});
