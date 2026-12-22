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
      name: 'raw SQL on a tenant table outside a tenant scope',
      code: repository(
        'return this.database.writeTarget().$executeRaw`DELETE FROM "feature_flags"`;',
      ),
      filename: MODULE_FILE,
      errors: unscoped,
    },
  ],
});
