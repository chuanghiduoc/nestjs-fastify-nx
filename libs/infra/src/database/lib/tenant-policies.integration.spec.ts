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
const STANDARD_TABLE = 'tenant_policy_standard';
const PROBE_TABLE = 'tenant_policy_probe';
const SCHEDULER_ROLE = 'scheduler_user';
const REFUSED = /row-level security/i;

const ORG = generateId();
const OTHER_ORG = generateId();

function tableWithPolicy(name: string, policy: string): string {
  return `
    CREATE TABLE "${name}" ("organizationId" uuid NOT NULL);
    ALTER TABLE "${name}" ENABLE ROW LEVEL SECURITY;
    ${policy}`;
}

async function tablesWithAnotherPolicy(client: Client): Promise<string[]> {
  const { rows } = await client.query<{ name: string; policies: unknown[] }>(`
    SELECT pg_class.relname AS name,
           COALESCE(json_agg(json_build_object(
             'permissive', policy.permissive, 'roles', policy.roles::text, 'cmd', policy.cmd,
             'qual', policy.qual, 'with_check', policy.with_check
           )) FILTER (WHERE policy.policyname IS NOT NULL), '[]') AS policies
      FROM pg_class
      LEFT JOIN pg_policies policy
        ON policy.schemaname = 'public'
       AND policy.tablename = pg_class.relname
       AND policy.roles <> '{${SCHEDULER_ROLE}}'
     WHERE pg_class.relrowsecurity
       AND NOT pg_class.relispartition
       AND pg_class.relnamespace = 'public'::regnamespace
     GROUP BY pg_class.relname
     ORDER BY pg_class.relname`);
  const standard = JSON.stringify(rows.find(({ name }) => name === STANDARD_TABLE)?.policies);
  return rows
    .filter(({ name }) => !(name in TABLES_WITH_OWN_POLICY_SPEC))
    .filter(({ policies }) => JSON.stringify(policies) !== standard)
    .map(({ name }) => name);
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
    ])('are reported by table when a table has %s', async (_, policy) => {
      await owner.query(tableWithPolicy(PROBE_TABLE, policy));

      expect(await tablesWithAnotherPolicy(owner)).toEqual([PROBE_TABLE]);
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
