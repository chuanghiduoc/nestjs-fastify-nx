import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { fixtureFile, typedRuleTester } from './__fixtures__/typed-rule-tester.mjs';
import { rawSqlTables } from './prisma-access.mjs';
import { createTableOwnershipRule } from './prisma-table-ownership.mjs';
import { loadPrismaSchema } from './prisma-schema.mjs';
import { TABLE_OWNERS, type TableGrant } from './table-ownership.map.mjs';

const MODULE_CLIENT = '../../../../generated/prisma/client';
const APP_CLIENT = '../../../generated/prisma/client';

const BASE_GRANTS: readonly TableGrant[] = [
  { accessor: 'modules/organizations', model: 'User', reason: 'fixture', test: 'fixture' },
  { accessor: 'apps/scheduler', model: 'User', reason: 'fixture', test: 'fixture' },
];

const MEMBERSHIP_GRANT: TableGrant = {
  accessor: 'modules/users',
  model: 'Member',
  reason: 'fixture',
  test: 'fixture',
};

function ruleWith(grants: readonly TableGrant[]) {
  return createTableOwnershipRule({ models: loadPrismaSchema(), owners: TABLE_OWNERS, grants });
}

const USERS_FILE = fixtureFile('libs/modules/src/users/sample.ts');
const ORGANIZATIONS_FILE = fixtureFile('libs/modules/src/organizations/sample.ts');
const SCHEDULER_FILE = fixtureFile('apps/scheduler/src/sample.ts');
const INFRA_FILE = fixtureFile('libs/infra/src/auth/sample.ts');
const FEATURE_FLAGS_FILE = fixtureFile('libs/modules/src/feature-flags/sample.ts');

function moduleCode(body: string): string {
  return `import type { PrismaClient, TransactionClient, UserWhereInput } from '${MODULE_CLIENT}';
declare const db: PrismaClient;
declare const tx: TransactionClient;
export async function run(): Promise<unknown> {
  const unused: UserWhereInput | undefined = undefined;
  void unused;
  ${body}
}
`;
}

function appCode(body: string): string {
  return `import type { PrismaClient } from '${APP_CLIENT}';
declare const db: PrismaClient;
export async function run(): Promise<unknown> {
  ${body}
}
`;
}

const ruleTester = typedRuleTester();

ruleTester.run('libs-groups/prisma-table-ownership', ruleWith(BASE_GRANTS), {
  valid: [
    { code: moduleCode('return db.user.findMany();'), filename: USERS_FILE },
    { code: moduleCode('return tx.user.findMany();'), filename: USERS_FILE },
    {
      code: moduleCode('return db.user.findMany({ include: { memberships: false } });'),
      filename: USERS_FILE,
    },
    {
      code: moduleCode("return db.user.findUnique({ where: { id: 'u' } });"),
      filename: ORGANIZATIONS_FILE,
    },
    { code: appCode('return db.user.findMany();'), filename: SCHEDULER_FILE },
    {
      code: moduleCode('return db.$queryRaw`SELECT "id" FROM "users"`;'),
      filename: USERS_FILE,
    },
    {
      code: moduleCode(
        "const session = { user: { id: 'u' } }; const req = { user: { id: 'u' } }; const dto = { team: 't' }; return [session.user.id, req.user.id, dto.team];",
      ),
      filename: USERS_FILE,
    },
    {
      code: moduleCode('const summary = { memberships: [] }; return summary;'),
      filename: USERS_FILE,
    },
    { code: moduleCode('return db.account.findMany();'), filename: INFRA_FILE },
    { code: moduleCode("return db.user['findMany']();"), filename: ORGANIZATIONS_FILE },
    {
      code: moduleCode('const users = db.user; return users.deleteMany({});'),
      filename: USERS_FILE,
    },
    {
      code: moduleCode('return db.$queryRaw`SELECT id AS "users" FROM feature_flags`;'),
      filename: FEATURE_FLAGS_FILE,
    },
    {
      code: moduleCode(
        'return db.$executeRaw`UPDATE organizations o SET name = u.name FROM users u WHERE u.id = o.id`;',
      ),
      filename: ORGANIZATIONS_FILE,
    },
  ],
  invalid: [
    {
      code: moduleCode('return db.featureFlag.findMany();'),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignDelegate' }],
    },
    {
      code: moduleCode('return db.featureFlag.findMany();'),
      filename: INFRA_FILE,
      errors: [{ messageId: 'foreignDelegate' }],
    },
    {
      code: moduleCode('return tx.member.findMany();'),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignDelegate' }],
    },
    {
      code: appCode('return db.featureFlag.findMany();'),
      filename: SCHEDULER_FILE,
      errors: [{ messageId: 'foreignDelegate' }],
    },
    {
      code: moduleCode("return db['featureFlag'].findMany();"),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignDelegate' }],
    },
    {
      code: moduleCode('const { member } = tx; return member.findMany();'),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode('return db.member.deleteMany({});'),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: appCode('return db.user.deleteMany({});'),
      filename: SCHEDULER_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode('const { user } = db; return user.findMany();'),
      filename: ORGANIZATIONS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode("return db.user.create({ data: { email: 'a@b.c' } });"),
      filename: ORGANIZATIONS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode("return db.user['update']({ where: { id: 'u' }, data: { name: 'n' } });"),
      filename: ORGANIZATIONS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode('const users = db.user; return users.deleteMany({});'),
      filename: ORGANIZATIONS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode('const users = db.user; return users.findMany();'),
      filename: ORGANIZATIONS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode("return db.$executeRawUnsafe('TRUNCATE users');"),
      filename: ORGANIZATIONS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode(
        "return db.$executeRaw`UPDATE users u SET name = o.name FROM organizations o WHERE o.id = 'o'`;",
      ),
      filename: ORGANIZATIONS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode('return db.$queryRaw`SELECT 1 FROM members m, "feature_flags" f`;'),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRawTable' }, { messageId: 'foreignRawTable' }],
    },
    {
      code: moduleCode(
        "const where: UserWhereInput = { memberships: { some: { organizationId: 'o' } } }; return db.user.findMany({ where });",
      ),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRelation' }],
    },
    {
      code: moduleCode(
        "return db.user.findMany({ where: { memberships: { some: { organizationId: 'o' } } } });",
      ),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRelation' }],
    },
    {
      code: moduleCode(
        'return db.user.findMany({ include: { memberships: { select: { role: true } } } });',
      ),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRelation' }],
    },
    {
      code: moduleCode('return db.user.findMany({ select: { id: true, memberships: true } });'),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRelation' }],
    },
    {
      code: moduleCode(
        'const include = { memberships: true }; return db.user.findMany({ include });',
      ),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRelation' }],
    },
    {
      code: moduleCode('return db.organization.findMany({ include: { _count: true } });'),
      filename: ORGANIZATIONS_FILE,
      errors: [{ messageId: 'foreignRelation' }],
    },
    {
      code: moduleCode(
        'const scoped = Math.random() > 0.5; return db.user.findMany({ where: { ...(scoped ? { memberships: { some: {} } } : {}), OR: [{ memberships: { none: {} } }] } });',
      ),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRelation' }, { messageId: 'foreignRelation' }],
    },
    {
      code: moduleCode('return db.$queryRaw`SELECT "key" FROM "feature_flags"`;'),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRawTable' }],
    },
    {
      code: appCode(
        'return db.$executeRawUnsafe(\'DELETE FROM "members" WHERE "role" = $1\', \'x\');',
      ),
      filename: SCHEDULER_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode('return db.$executeRaw`DELETE FROM "users"`;'),
      filename: ORGANIZATIONS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: moduleCode(
        "return db.$queryRawUnsafe('DELETE FROM users WHERE id = $1 RETURNING id', 'u');",
      ),
      filename: ORGANIZATIONS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    {
      code: appCode(
        'return db.$queryRaw`SELECT sf.id FROM stored_files sf LEFT JOIN organizations o ON o.id = sf."organizationId"`;',
      ),
      filename: SCHEDULER_FILE,
      errors: [{ messageId: 'foreignRawTable' }, { messageId: 'foreignRawTable' }],
    },
  ],
});

function queriesCode(names: string, body: string): string {
  return `import { ${names} } from '../../../../queries';\n${moduleCode(body)}`;
}

ruleTester.run(
  'libs-groups/prisma-table-ownership (values kept elsewhere)',
  ruleWith(BASE_GRANTS),
  {
    valid: [
      {
        name: 'imported constants and a helper without a relation',
        code: queriesCode(
          'SUMMARY, WITHOUT_MEMBERSHIPS, byEmail',
          "return [db.user.findMany({ select: SUMMARY, where: byEmail('a@b.c') }), db.user.findMany({ include: WITHOUT_MEMBERSHIPS })];",
        ),
        filename: USERS_FILE,
      },
      {
        name: 'variables of scalar data',
        code: moduleCode(
          "const row: { id: string; email?: string; createdAt: Date } = JSON.parse('{}'); const ids: string[] = []; const { email = 'a@b.c' } = row; return [db.user.findMany({ where: { ...row, email, OR: ids.map((id) => ({ id })) }, take: ids.length }), db.user.create({ data: { email } })];",
        ),
        filename: USERS_FILE,
      },
    ],
    invalid: [
      ...[
        ['an imported constant', 'WITH_MEMBERSHIPS', '{ include: WITH_MEMBERSHIPS }'],
        ['an imported constant under a namespace', 'QUERIES', '{ include: QUERIES.include }'],
        ['an imported constant that is spread', 'QUERIES', '{ ...QUERIES }'],
        ['an imported function', 'byRole', "{ where: { AND: [byRole('owner')] } }"],
      ].map(([name, imported, query]) => ({
        name,
        code: queriesCode(imported, `return db.user.findMany(${query});`),
        filename: USERS_FILE,
        errors: [{ messageId: 'foreignRelation' }],
      })),
      {
        name: 'a function of the same file without a return type',
        code: moduleCode(
          'const withMemberships = () => ({ memberships: true }); return db.user.findMany({ include: withMemberships() });',
        ),
        filename: USERS_FILE,
        errors: [{ messageId: 'foreignRelation' }],
      },
      {
        name: 'a list spread into a filter',
        code: moduleCode(
          "const filters = [{ memberships: { some: { role: 'owner' } } }]; return db.user.findMany({ where: { AND: [...filters] } });",
        ),
        filename: USERS_FILE,
        errors: [{ messageId: 'foreignRelation' }],
      },
      {
        name: 'a computed relation key',
        code: moduleCode("return db.user.findMany({ include: { ['memberships']: true } });"),
        filename: USERS_FILE,
        errors: [{ messageId: 'foreignRelation' }],
      },
      ...[
        ['a function without a body', 'savedFilter', '{ where: savedFilter() }'],
        ['an awaited value', 'savedInclude', '{ include: await savedInclude() }'],
      ].map(([name, imported, query]) => ({
        name,
        code: queriesCode(imported, `return db.user.findMany(${query});`),
        filename: USERS_FILE,
        errors: [{ messageId: 'unresolvedQuery' }],
      })),
      {
        name: 'a parameter that can hold a relation',
        code: moduleCode(
          'const find = (where: UserWhereInput) => db.user.findMany({ where }); return find({});',
        ),
        filename: USERS_FILE,
        errors: [{ messageId: 'unresolvedQuery' }],
      },
      {
        name: 'a mapped list of nested writes',
        code: moduleCode(
          "const emails: string[] = []; const [data] = emails.map((email) => ({ email, memberships: { create: [{ organizationId: 'o' }] } })); return db.user.create({ data });",
        ),
        filename: USERS_FILE,
        errors: [{ messageId: 'unresolvedQuery' }],
      },
    ],
  },
);

ruleTester.run('libs-groups/prisma-table-ownership (raw SQL out of sight)', ruleWith(BASE_GRANTS), {
  valid: [
    {
      name: 'a method that has the name of an SQL fragment',
      code: moduleCode("const { join } = { join: () => 'x' }; return [join(), ['a'].join('/')];"),
      filename: USERS_FILE,
    },
  ],
  invalid: [
    ...[
      ['destructured', 'const { $queryRaw } = db; return $queryRaw`SELECT 1`;'],
      ['renamed', 'const { $executeRaw: run } = tx; return run`DELETE FROM members`;'],
      [
        'taken in a parameter',
        'return db.$transaction(async ({ $queryRaw }) => $queryRaw`SELECT 1`);',
      ],
      ['kept in a variable', 'const query = db.$queryRaw; return query`SELECT 1`;'],
      ['bound', 'return db.$queryRaw.bind(db)`SELECT 1`;'],
    ].map(([name, body]) => ({
      name: `a raw method ${name}`,
      code: moduleCode(body),
      filename: USERS_FILE,
      errors: [{ messageId: 'detachedRawMethod' }],
    })),
    {
      name: 'a delegate taken in the parameter of a transaction',
      code: moduleCode('return db.$transaction(async ({ member }) => member.findMany());'),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignWrite' }],
    },
    ...[
      ['a renamed import', 'import { Prisma as P2 }', 'P2.sql`SELECT 1`'],
      ['a variable', 'import { Prisma }', '(() => { const P = Prisma; return P.join([]); })()'],
      [
        'destructuring',
        'import { Prisma }',
        '(() => { const { sql } = Prisma; return sql`SELECT 1`; })()',
      ],
      ['the module namespace', 'import * as db', 'db.Prisma.sql`SELECT 1`'],
    ].map(([name, imported, expression]) => ({
      name: `an SQL fragment through ${name}`,
      code: `${imported} from '${MODULE_CLIENT}';\nexport const fragment = ${expression};\n`,
      filename: USERS_FILE,
      errors: [{ messageId: 'sqlFragment' }],
    })),
  ],
});

describe('rawSqlTables', () => {
  it.each([
    ['after a block comment', 'SELECT 1 FROM /* x */ members'],
    ['after a nested block comment', 'SELECT 1 FROM /* a /* b */ c */ members'],
    ['after a line comment', 'SELECT 1 FROM -- c\n members'],
    ['inside a keyword pair', 'DELETE/**/FROM members'],
    ['after a subquery', 'SELECT 1 FROM (SELECT 1) g, members m'],
    ['after a lateral subquery', 'SELECT 1 FROM LATERAL (SELECT 1, 2) AS g(a, b), members m'],
    ['after a function', 'SELECT 1 FROM unnest(ARRAY[1, 2]) WITH ORDINALITY AS g(a, b), members'],
    ['after a join condition', 'SELECT 1 FROM a JOIN b ON a.id = b.id, members'],
    ['in parentheses', 'SELECT 1 FROM (members m CROSS JOIN a)'],
    ['after a literal with a comment marker', "SELECT '/*', '--' FROM members WHERE x = '*/'"],
    ['after an escaped quote', "SELECT 'it''s --', E'it\\'s --' FROM members"],
    ['in a dollar-quoted block', 'DO $$ BEGIN PERFORM 1 FROM members; END $$'],
  ])('finds a table %s', (_name, sql) => {
    expect([...rawSqlTables(sql, 'read').keys()]).toContain('members');
  });

  it.each([
    ['a comment', 'SELECT 1 /* FROM members */ -- FROM members'],
    ['the columns after the source list', 'SELECT 1 FROM a WHERE x = 1 ORDER BY b, members'],
    ['the selected columns of an insert', 'INSERT INTO a SELECT b, members FROM c'],
    ['the assignments of an update', 'UPDATE a SET b = 1, members = 2'],
  ])('does not read %s as a table', (_name, sql) => {
    expect([...rawSqlTables(sql, 'read').keys()]).not.toContain('members');
  });

  it('collects the names in table positions, quoted or not', () => {
    expect(
      rawSqlTables(
        'SELECT MIN("createdAt") AS "users" FROM "outbox_events" o JOIN public.members m ON true',
        'read',
      ),
    ).toEqual(
      new Map([
        ['outbox_events', 'read'],
        ['members', 'read'],
      ]),
    );
  });

  it('collects every table of a comma-separated list', () => {
    expect([
      ...rawSqlTables('SELECT 1 FROM members m, "users" AS u, teams', 'read').keys(),
    ]).toEqual(['members', 'users', 'teams']);
    expect(rawSqlTables('TRUNCATE members, "users"', 'write')).toEqual(
      new Map([
        ['members', 'write'],
        ['users', 'write'],
      ]),
    );
  });

  it('marks only the written table of a read method as written', () => {
    const tables = rawSqlTables(
      'DELETE FROM "organization_roles" WHERE "id" IN (SELECT "id" FROM members)',
      'read',
    );
    expect(tables.get('organization_roles')).toBe('write');
    expect(tables.get('members')).toBe('read');
  });

  it('marks only the written table of an execute method as written', () => {
    const tables = rawSqlTables(
      'UPDATE organizations o SET name = u.name FROM users u WHERE u.id = o.id',
      'write',
    );
    expect(tables).toEqual(
      new Map([
        ['organizations', 'write'],
        ['users', 'read'],
      ]),
    );
  });

  it('marks an unquoted truncate target as written', () => {
    expect(rawSqlTables('TRUNCATE users', 'write')).toEqual(new Map([['users', 'write']]));
    expect(rawSqlTables('TRUNCATE TABLE ONLY "users" CASCADE', 'read')).toEqual(
      new Map([['users', 'write']]),
    );
  });

  it('marks an altered or dropped table as written', () => {
    expect(rawSqlTables('ALTER TABLE users DISABLE TRIGGER t', 'read')).toEqual(
      new Map([['users', 'write']]),
    );
    expect(rawSqlTables('DROP TABLE IF EXISTS public."audit_logs_2026_01"', 'read')).toEqual(
      new Map([['audit_logs_2026_01', 'write']]),
    );
  });

  it('marks every table of an execute method with no recognised write target as written', () => {
    expect(rawSqlTables('SELECT 1 FROM members', 'write').get('members')).toBe('write');
  });
});

ruleTester.run(
  'libs-groups/prisma-table-ownership (declared membership grant)',
  ruleWith([...BASE_GRANTS, MEMBERSHIP_GRANT]),
  {
    valid: [
      {
        code: moduleCode(
          "const where: UserWhereInput = { memberships: { some: { organizationId: 'o' } } }; return db.user.findMany({ where, include: { memberships: { select: { role: true } } } });",
        ),
        filename: USERS_FILE,
      },
    ],
    invalid: [
      {
        code: moduleCode(
          "return db.user.create({ data: { email: 'a@b.c', memberships: { create: [{ organizationId: 'o' }] } } });",
        ),
        filename: USERS_FILE,
        errors: [{ messageId: 'foreignWrite' }],
      },
      {
        code: moduleCode(
          "return db.user.update({ where: { id: 'u' }, data: { memberships: { create: [{ organizationId: 'o' }] } } });",
        ),
        filename: USERS_FILE,
        errors: [{ messageId: 'foreignWrite' }],
      },
    ],
  },
);

describe('prisma-table-ownership with a model that has no owner', () => {
  it('stops lint and names the model', () => {
    const owners = Object.fromEntries(
      Object.entries(TABLE_OWNERS).filter(([model]) => model !== 'User'),
    );

    expect(() =>
      createTableOwnershipRule({ models: loadPrismaSchema(), owners, grants: [] }),
    ).toThrow(/without an owner in TABLE_OWNERS: User$/);
  });
});

describe('prisma-table-ownership without type information', () => {
  it('fails loud instead of silently skipping the file', () => {
    const linter = new Linter();
    const config = {
      files: ['**/*.ts'],
      languageOptions: { parser: tseslint.parser },
      plugins: { ownership: { rules: { 'prisma-table-ownership': ruleWith(BASE_GRANTS) } } },
      rules: { 'ownership/prisma-table-ownership': 'error' as const },
    };

    expect(() =>
      linter.verify(moduleCode('return db.user.findMany();'), config, { filename: USERS_FILE }),
    ).toThrow(/type information/);
  });
});

const ACCESS_FILTER = `${'../'.repeat(10)}libs/core/src/lib/authorization/access-filter`;
const AUTHORIZATION_PORT = `${'../'.repeat(10)}libs/core/src/lib/authorization/authorization.port`;

function filteredCode(base: string, narrowing = 'filter'): string {
  return `import type { PrismaClient, UserWhereInput } from '${MODULE_CLIENT}';
import { applyAccessFilter } from '${ACCESS_FILTER}';
import type { AccessFilter } from '${AUTHORIZATION_PORT}';
declare const db: PrismaClient;
export async function run(filter: AccessFilter): Promise<unknown> {
  const where = applyAccessFilter<UserWhereInput>(${base}, ${narrowing});
  return where === null ? [] : db.user.findMany({ where });
}
`;
}

ruleTester.run('a query that applyAccessFilter() narrows', ruleWith([]), {
  valid: [{ code: filteredCode("{ email: 'a@b.example' }"), filename: USERS_FILE }],
  invalid: [
    {
      code: filteredCode('{ memberships: { some: {} } }'),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRelation' }],
    },
    {
      code: filteredCode('{}', "{ kind: 'predicate', where: { memberships: { some: {} } } }"),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRelation' }],
    },
  ],
});
