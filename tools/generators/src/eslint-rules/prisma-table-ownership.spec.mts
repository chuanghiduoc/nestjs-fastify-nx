import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { fixtureFile, typedRuleTester } from './__fixtures__/typed-rule-tester.mjs';
import { rawSqlTables } from './prisma-access.mjs';
import { createTableOwnershipRule } from './prisma-table-ownership.mjs';
import { loadPrismaSchema } from './prisma-schema.mjs';
import { TABLE_OWNERS, type TableGrant } from './table-ownership.map.mjs';

const GRANTS: readonly TableGrant[] = [
  { accessor: 'modules/organizations', model: 'User', reason: 'fixture', test: 'fixture' },
  { accessor: 'apps/scheduler', model: 'User', reason: 'fixture', test: 'fixture' },
];

function ruleWith(grants: readonly TableGrant[]) {
  return createTableOwnershipRule({ models: loadPrismaSchema(), owners: TABLE_OWNERS, grants });
}

const USERS_FILE = fixtureFile('libs/modules/src/users/sample.ts');
const ORGANIZATIONS_FILE = fixtureFile('libs/modules/src/organizations/sample.ts');
const FEATURE_FLAGS_FILE = fixtureFile('libs/modules/src/feature-flags/sample.ts');
const INFRA_FILE = fixtureFile('libs/infra/src/auth/sample.ts');
const SCHEDULER_FILE = fixtureFile('apps/scheduler/src/sample.ts');

function code(body: string): string {
  return `import type { DatabaseQueries, ModelFields, PrismaClient, TransactionClient } from '@fixture/database';
declare const db: PrismaClient;
declare const tx: TransactionClient;
declare const queries: DatabaseQueries;
export type Row = ModelFields<'User'>;
export function run(): unknown {
  void [db, tx, queries];
  ${body}
}
`;
}

const foreignWrite = [{ messageId: 'foreignWrite' }];

type Case = [name: string, body: string];

const OWNED: Case[] = [
  ['the client', 'return db.orm.public.User.all();'],
  ['a transaction', "return tx.orm.public.User.where({ id: 'u' }).deleteAndCount();"],
  ['the active client', 'return queries.orm.public.User.all();'],
  ['a variable', 'const users = db.orm.public.User; return users.deleteAll();'],
  ['destructuring', 'const { User } = db.orm.public; return User.all();'],
  ['the SQL builder', "return db.sql.public.users.update({ name: 'n' }).build();"],
  ['raw SQL', 'return db.raw.sql`DELETE FROM "users"`.affectedCount().build();'],
  [
    'an object that has the name of a relation',
    "const dto = { memberships: ['m'], user: { id: 'u' } }; return [dto.memberships, dto.user.id];",
  ],
];

const GRANTED: Case[] = [
  ['a read of rows', "return db.orm.public.User.where({ id: 'u' }).select('id').all();"],
  ['a read under a computed name', "return db.orm.public['User'].first();"],
  ['a prepared read', "return db.orm.public.User.where({ id: 'u' }).prepared.first();"],
  ['an aggregate', 'return db.orm.public.User.aggregate((rows) => ({ total: rows.count() }));'],
  ['an include', "return db.orm.public.Member.include('user').all();"],
  [
    'a filter on a relation',
    "return db.orm.public.Member.where((row) => row.user.some({ id: 'u' })).all();",
  ],
  ['a select of the SQL builder', "return db.sql.public.users.select('id').build();"],
  [
    'a joined table',
    'return db.sql.public.members.innerJoin(db.sql.public.users, (f, fns) => fns.eq(f.members.userId, f.users.id)).select((f) => ({ id: f.users.id })).build();',
  ],
  ['the columns of a table', 'return db.sql.public.users.columns.id;'],
  [
    'a source of an update in raw SQL',
    'return db.raw.sql`UPDATE organizations o SET name = u.name FROM users u WHERE u.id = o.id`.affectedCount().build();',
  ],
];

const FOREIGN_READS: [name: string, body: string, messageId: string][] = [
  ['the client', 'return db.orm.public.FeatureFlag.all();', 'foreignModel'],
  ['a transaction', 'return tx.orm.public.Member.first();', 'foreignModel'],
  ['a computed name', "return db.orm.public['FeatureFlag'].all();", 'foreignModel'],
  ['an include', "return db.orm.public.User.include('memberships').all();", 'foreignRelation'],
  [
    'a filter on a relation',
    'return db.orm.public.User.where((row) => row.memberships.some()).all();',
    'foreignRelation',
  ],
  [
    'a destructured filter on a relation',
    'return db.orm.public.User.where(({ memberships }) => memberships.none()).all();',
    'foreignRelation',
  ],
  [
    'a condition that a function builds',
    'return (row: Row) => row.memberships.some();',
    'foreignRelation',
  ],
  ['the SQL builder', "return db.sql.public.members.select('id').build();", 'foreignTable'],
  [
    'a joined table',
    'return db.sql.public.users.innerJoin(db.sql.public.members, (f, fns) => fns.eq(f.members.userId, f.users.id)).select((f) => ({ id: f.users.id })).build();',
    'foreignTable',
  ],
  [
    'raw SQL',
    'return db.raw.sql`SELECT "key" FROM "feature_flags"`.returnsRow({ key: \'pg/text@1\' }).build();',
    'foreignTable',
  ],
  [
    'a raw tag that a variable holds',
    "const { sql } = db.raw; return sql`SELECT 1 FROM members`.returnsRow({ one: 'pg/int4@1' }).build();",
    'foreignTable',
  ],
  [
    'a raw fragment in the SQL builder',
    "return db.sql.public.users.select('id').where((f, fns) => fns.raw`EXISTS (SELECT 1 FROM members m WHERE m.\"userId\" = ${f.id})`.returns('pg/bool@1')).build();",
    'foreignTable',
  ],
  [
    'a raw fragment in a filter',
    'return db.orm.public.User.where((row, { fns }) => fns.raw`EXISTS (SELECT 1 FROM members m WHERE m."userId" = ${row.id})`.returns(\'pg/bool@1\')).all();',
    'foreignTable',
  ],
];

const FOREIGN_WRITES: Case[] = [
  ['a create', "return db.orm.public.User.create({ email: 'a@b.c' });"],
  ['an update', "return db.orm.public.User.where({ id: 'u' }).updateAndCount({ name: 'n' });"],
  ['a delete', "return db.orm.public.User.where({ id: 'u' }).deleteAll();"],
  ['an upsert', "return db.orm.public.User['upsert']({ create: { email: 'a@b.c' }, update: {} });"],
  ['a model in a variable', 'const users = db.orm.public.User; return users.all();'],
  ['a destructured model', 'const { User } = db.orm.public; return User.all();'],
  ['a query that leaves the statement', "return db.orm.public.User.where({ id: 'u' });"],
  [
    'an insert of the SQL builder',
    "return db.sql.public.users.insert([{ email: 'a@b.c' }]).build();",
  ],
  ['a table in a variable', "const { users } = db.sql.public; return users.select('id').build();"],
  ['a delete in raw SQL', 'return db.raw.sql`DELETE FROM "users"`.affectedCount().build();'],
  [
    'a delete in raw SQL that returns rows',
    "return db.raw.sql`DELETE FROM users RETURNING id`.returnsRow({ id: 'pg/uuid@1' }).build();",
  ],
  [
    'a nested create',
    "return db.orm.public.Member.where({ id: 'm' }).updateFirst({ user: (user) => user.create({ email: 'a@b.c' }) });",
  ],
  [
    'a nested connect',
    "return db.orm.public.Member.where({ id: 'm' }).updateFirst({ user: (user) => user.connect({ id: 'u' }) });",
  ],
];

const UNREADABLE: Case[] = [
  [
    'a model name from a variable',
    "const name = 'User' as 'User' | 'Member'; return db.orm.public[name];",
  ],
  [
    'a relation name from a variable',
    "const relation = 'memberships' as const; return db.orm.public.User.include(relation).all();",
  ],
  [
    'SQL from a function call',
    'return (parts: TemplateStringsArray) => db.raw.sql(parts).affectedCount().build();',
  ],
];

typedRuleTester().run('libs-groups/prisma-table-ownership', ruleWith(GRANTS), {
  valid: [
    ...OWNED.map(([name, body]) => ({
      name: `an owned table through ${name}`,
      code: code(body),
      filename: USERS_FILE,
    })),
    ...GRANTED.map(([name, body]) => ({
      name: `a granted table through ${name}`,
      code: code(body),
      filename: ORGANIZATIONS_FILE,
    })),
    {
      name: 'a granted table in an app',
      code: code('return db.orm.public.User.all();'),
      filename: SCHEDULER_FILE,
    },
    {
      name: 'an owned table in infra',
      code: code('return db.orm.public.Account.all();'),
      filename: INFRA_FILE,
    },
    {
      name: 'a column alias that has the name of a table',
      code: code(
        'return db.raw.sql`SELECT id AS "users" FROM feature_flags`.returnsRow({ users: \'pg/uuid@1\' }).build();',
      ),
      filename: FEATURE_FLAGS_FILE,
    },
  ],
  invalid: [
    ...FOREIGN_READS.map(([name, body, messageId]) => ({
      name: `a foreign read through ${name}`,
      code: code(body),
      filename: USERS_FILE,
      errors: [{ messageId }],
    })),
    ...FOREIGN_WRITES.map(([name, body]) => ({
      name: `a write to a granted table through ${name}`,
      code: code(body),
      filename: ORGANIZATIONS_FILE,
      errors: foreignWrite,
    })),
    ...UNREADABLE.map(([name, body]) => ({
      name,
      code: code(body),
      filename: USERS_FILE,
      errors: [{ messageId: 'unreadableQuery' }],
    })),
    {
      name: 'a foreign read through each level of a nested include',
      code: code(
        "return db.orm.public.User.include('sessions', (sessions) => sessions.include('activeTeam')).all();",
      ),
      filename: USERS_FILE,
      errors: [{ messageId: 'foreignRelation' }, { messageId: 'foreignRelation' }],
    },
    {
      name: 'a foreign table in infra',
      code: code('return db.orm.public.FeatureFlag.all();'),
      filename: INFRA_FILE,
      errors: [{ messageId: 'foreignModel' }],
    },
    {
      name: 'a foreign table in an app',
      code: code(
        "return db.raw.sql`SELECT sf.id FROM stored_files sf LEFT JOIN organizations o ON o.id = sf.id`.returnsRow({ id: 'pg/uuid@1' }).build();",
      ),
      filename: SCHEDULER_FILE,
      errors: [{ messageId: 'foreignTable' }, { messageId: 'foreignTable' }],
    },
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

  it('marks only the written table of a statement that writes as written', () => {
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
      plugins: { ownership: { rules: { 'prisma-table-ownership': ruleWith(GRANTS) } } },
      rules: { 'ownership/prisma-table-ownership': 'error' as const },
    };

    expect(() =>
      linter.verify(code('return db.orm.public.User.all();'), config, { filename: USERS_FILE }),
    ).toThrow(/type information/);
  });
});
