import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  apiRoleUrl,
  createMigratedTestDatabase,
  type TestDatabase,
} from '@nestjs-fastify-nx/testing';
import { generateId } from '@nestjs-fastify-nx/shared';

const TABLES_WITH_OWN_POLICY_SPEC: Readonly<Record<string, string>> = {
  audit_logs: 'libs/modules/src/audit-log/infrastructure/repositories',
};
const TENANT_CHECK = `("organizationId" = NULLIF(current_setting('app.current_org_id', true), '')::uuid)`;
const TENANT_OR_NONE_CHECK = `("organizationId" IS NULL OR ${TENANT_CHECK})`;
const STANDARD_TABLE = 'tenant_policy_standard';
const INSERT_TABLE = 'tenant_policy_insert';
const PROBE_TABLE = 'tenant_policy_probe';
const SYSTEM_ROLE = 'system_access';
const REFUSED = /row-level security/i;

const ORG = generateId();
const OTHER_ORG = generateId();

function tableWithPolicy(name: string, policy: string, column = 'organizationId'): string {
  return `
    CREATE TABLE "${name}" ("${column}" uuid);
    ALTER TABLE "${name}" ENABLE ROW LEVEL SECURITY;
    ${policy}`;
}

function insertPolicy(check: string, table = PROBE_TABLE): string {
  return `CREATE POLICY inserts ON "${table}" FOR INSERT WITH CHECK ${check};`;
}

const INSERT_ANY = insertPolicy('(true)');

interface Policy {
  readonly permissive: string;
  readonly cmd: string;
  readonly with_check: string | null;
}

interface ProtectedTable {
  readonly name: string;
  readonly hasOrganization: boolean;
  readonly policies: readonly Policy[];
}

async function readProtectedTables(client: Client): Promise<ProtectedTable[]> {
  const { rows } = await client.query<ProtectedTable>(`
    SELECT pg_class.relname AS name,
           EXISTS (
             SELECT 1
               FROM pg_attribute
              WHERE pg_attribute.attrelid = pg_class.oid
                AND pg_attribute.attname = 'organizationId'
                AND NOT pg_attribute.attisdropped
           ) AS "hasOrganization",
           COALESCE(json_agg(json_build_object(
             'permissive', policy.permissive, 'roles', policy.roles::text, 'cmd', policy.cmd,
             'qual', policy.qual, 'with_check', policy.with_check
           )) FILTER (WHERE policy.policyname IS NOT NULL), '[]') AS policies
      FROM pg_class
      LEFT JOIN pg_policies policy
        ON policy.schemaname = 'public'
       AND policy.tablename = pg_class.relname
       AND policy.roles <> '{${SYSTEM_ROLE}}'
     WHERE pg_class.relrowsecurity
       AND NOT pg_class.relispartition
       AND pg_class.relnamespace = 'public'::regnamespace
     GROUP BY pg_class.oid, pg_class.relname
     ORDER BY pg_class.relname`);
  return rows;
}

function admitsOnlyInserts(
  { hasOrganization, policies }: ProtectedTable,
  tenantChecks: readonly Policy['with_check'][],
): boolean {
  return (
    policies.length > 0 &&
    policies.every(
      ({ permissive, cmd, with_check }) =>
        permissive === 'PERMISSIVE' &&
        cmd === 'INSERT' &&
        (!hasOrganization || tenantChecks.includes(with_check)),
    )
  );
}

async function tablesWithAnotherPolicy(client: Client): Promise<string[]> {
  const tables = await readProtectedTables(client);
  const policiesOf = (table: string) => tables.find(({ name }) => name === table)?.policies ?? [];
  const standard = JSON.stringify(policiesOf(STANDARD_TABLE));
  const tenantChecks = [STANDARD_TABLE, INSERT_TABLE]
    .flatMap(policiesOf)
    .map(({ with_check }) => with_check);
  return tables
    .filter(({ name }) => !(name in TABLES_WITH_OWN_POLICY_SPEC))
    .filter(({ policies }) => JSON.stringify(policies) !== standard)
    .filter((table) => !admitsOnlyInserts(table, tenantChecks))
    .map(({ name }) => name);
}

async function tablesClosedToTheSystem(client: Client): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(`
    SELECT relname AS name
      FROM pg_class
     WHERE relrowsecurity
       AND NOT relispartition
       AND relnamespace = 'public'::regnamespace
       AND NOT EXISTS (
         SELECT FROM pg_policies
          WHERE schemaname = 'public'
            AND tablename = relname
            AND roles = '{${SYSTEM_ROLE}}'
            AND permissive = 'PERMISSIVE'
            AND cmd = 'ALL'
            AND qual = 'true'
            AND with_check = 'true'
       )
     ORDER BY relname`);
  return rows.map(({ name }) => name);
}

describe('tenant policies', () => {
  let database: TestDatabase;
  let owner: Client;
  let tenant: Client;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    owner = new Client({ connectionString: database.url });
    tenant = new Client({ connectionString: apiRoleUrl(database.url) });
    await Promise.all([owner.connect(), tenant.connect()]);
    await owner.query(
      tableWithPolicy(
        STANDARD_TABLE,
        `CREATE POLICY standard ON "${STANDARD_TABLE}" USING ${TENANT_CHECK} WITH CHECK ${TENANT_CHECK};`,
      ),
    );
    await owner.query(
      tableWithPolicy(INSERT_TABLE, insertPolicy(TENANT_OR_NONE_CHECK, INSERT_TABLE)),
    );
  });

  afterAll(async () => {
    await Promise.all([tenant?.end(), owner?.end()]);
    await database?.drop();
  });

  describe('of each table with row-level security', () => {
    afterEach(() => owner.query(`DROP TABLE IF EXISTS "${PROBE_TABLE}"`));

    it('are the standard policy', async () => {
      expect(await tablesWithAnotherPolicy(owner)).toEqual([]);
    });

    it('admit the system role to every row', async () => {
      const probes = [STANDARD_TABLE, INSERT_TABLE];

      expect(await tablesClosedToTheSystem(owner)).toEqual(probes.sort());
    });

    it.each([
      ['no policy', ''],
      [
        'a policy for reads only',
        `CREATE POLICY probe ON "${PROBE_TABLE}" FOR SELECT USING (true);`,
      ],
      ['a policy that admits every row', `CREATE POLICY probe ON "${PROBE_TABLE}" USING (true);`],
      [
        'a second policy',
        `CREATE POLICY standard ON "${PROBE_TABLE}" USING ${TENANT_CHECK} WITH CHECK ${TENANT_CHECK};
         CREATE POLICY probe ON "${PROBE_TABLE}" USING (true);`,
      ],
      ['a policy for inserts into any organization', INSERT_ANY],
      [
        'only a restrictive policy for inserts',
        `CREATE POLICY probe ON "${PROBE_TABLE}" AS RESTRICTIVE FOR INSERT WITH CHECK ${TENANT_CHECK};`,
      ],
    ])('are reported by table when a table has %s', async (_, policy) => {
      await owner.query(tableWithPolicy(PROBE_TABLE, policy));

      expect(await tablesWithAnotherPolicy(owner)).toContain(PROBE_TABLE);
    });

    it('are reported when a table without an organization also admits reads', async () => {
      const policies = `${INSERT_ANY} CREATE POLICY reads ON "${PROBE_TABLE}" FOR SELECT USING (true);`;
      await owner.query(tableWithPolicy(PROBE_TABLE, policies, 'deliveryId'));

      expect(await tablesWithAnotherPolicy(owner)).toContain(PROBE_TABLE);
    });

    it.each([
      ['any row, without an organization', INSERT_ANY, 'deliveryId'],
      ['the rows of the organization', insertPolicy(TENANT_CHECK), 'organizationId'],
      [
        'the rows of the organization or of none',
        insertPolicy(TENANT_OR_NONE_CHECK),
        'organizationId',
      ],
    ])('can admit only inserts of %s', async (_, policy, column) => {
      await owner.query(tableWithPolicy(PROBE_TABLE, policy, column));

      expect(await tablesWithAnotherPolicy(owner)).not.toContain(PROBE_TABLE);
    });
  });

  describe('for the role of the api', () => {
    const FLAG = generateId();
    const OTHER_FLAG = generateId();

    beforeEach(async () => {
      await owner.query('TRUNCATE organizations CASCADE');
      await owner.query(
        "INSERT INTO organizations (id, name, slug) VALUES ($1, 'A', 'org-a'), ($2, 'B', 'org-b')",
        [ORG, OTHER_ORG],
      );
      await insertFlag(owner, FLAG, ORG);
      await insertFlag(owner, OTHER_FLAG, OTHER_ORG);
    });

    function insertFlag(client: Client, id: string, organizationId: string) {
      return client.query(
        `INSERT INTO feature_flags (id, "organizationId", key, "updatedAt") VALUES ($1, $2, $3, NOW())`,
        [id, organizationId, `flag.${id}`],
      );
    }

    async function inOrganization<R>(run: () => Promise<R>): Promise<R> {
      await tenant.query('BEGIN');
      try {
        await tenant.query("SELECT set_config('app.current_org_id', $1, true)", [ORG]);
        return await run();
      } finally {
        await tenant.query('COMMIT');
      }
    }

    const visibleFlags = async (client: Client) =>
      (await client.query<{ id: string }>('SELECT id FROM feature_flags')).rows.map(({ id }) => id);

    it('hide every row and refuse a write without an organization', async () => {
      expect(await visibleFlags(tenant)).toEqual([]);
      await expect(insertFlag(tenant, generateId(), ORG)).rejects.toThrow(REFUSED);
    });

    it('show and accept only the rows of the organization', async () => {
      const added = generateId();

      const visible = await inOrganization(async () => {
        await insertFlag(tenant, added, ORG);
        return visibleFlags(tenant);
      });

      expect(visible.sort()).toEqual([FLAG, added].sort());
    });

    it('refuse a row for another organization', async () => {
      await expect(
        inOrganization(() => insertFlag(tenant, generateId(), OTHER_ORG)),
      ).rejects.toThrow(REFUSED);
      await expect(
        inOrganization(() =>
          tenant.query('UPDATE feature_flags SET "organizationId" = $1 WHERE id = $2', [
            OTHER_ORG,
            FLAG,
          ]),
        ),
      ).rejects.toThrow(REFUSED);
    });

    it('protect the rows of another organization from an update and a delete', async () => {
      const [updated, deleted] = await inOrganization(async () => [
        await tenant.query('UPDATE feature_flags SET enabled = true WHERE id = $1', [OTHER_FLAG]),
        await tenant.query('DELETE FROM feature_flags WHERE id = $1', [OTHER_FLAG]),
      ]);

      expect([updated.rowCount, deleted.rowCount]).toEqual([0, 0]);
      expect(await visibleFlags(owner)).toContain(OTHER_FLAG);
    });

    it('forget the organization at the end of the transaction', async () => {
      expect(await inOrganization(() => visibleFlags(tenant))).toEqual([FLAG]);
      expect(await visibleFlags(tenant)).toEqual([]);
    });

    it('let the delete of an organization remove its rows', async () => {
      await tenant.query('DELETE FROM organizations WHERE id = $1', [ORG]);

      expect(await visibleFlags(owner)).toEqual([OTHER_FLAG]);
    });
  });
});
