import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { AuthorizationModule } from '@nestjs-fastify-nx/infra/authorization';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DOMAIN_EVENTS, generateId, PERMISSIONS, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { ApiKeysModule } from './api-keys.module';
import { AuthenticateApiKeyCommand } from './application/commands/authenticate-api-key';
import { CreateApiKeyCommand, type CreateApiKeyInput } from './application/commands/create-api-key';
import { RevokeApiKeyCommand } from './application/commands/revoke-api-key';
import { ListApiKeysQuery, type ListApiKeysFilters } from './application/queries/list-api-keys';
import { apiKeyIssuedPayloadSchema, apiKeyRevokedPayloadSchema } from './contract';
import { hashApiKey } from './domain/api-key-secret';

const ORG = generateId();
const OTHER_ORG = generateId();
const OWNER = generateId();
const MEMBER = generateId();
const SCOPES = [PERMISSIONS.FEATURE_FLAG_READ];
const MINUTE_MS = 60_000;

type Harness = ModuleHarness<PrismaService>;

async function seedMembers({ owner }: Harness): Promise<void> {
  await owner.db.orm.public.Organization.createAll([
    { id: ORG, name: 'First', slug: 'first' },
    { id: OTHER_ORG, name: 'Second', slug: 'second' },
  ]);
  await owner.db.orm.public.User.createAll(
    [OWNER, MEMBER].map((id) => ({
      id,
      email: `${id}@test.local`,
      name: 'Member',
      updatedAt: new Date(),
    })),
  );
  await owner.db.orm.public.Member.createAll([
    { organizationId: ORG, userId: OWNER, role: SYSTEM_ROLES.OWNER },
    { organizationId: OTHER_ORG, userId: OWNER, role: SYSTEM_ROLES.OWNER },
  ]);
}

interface StoredApiKey {
  readonly organizationId?: string;
  readonly createdAt?: Date;
  readonly expiresAt?: Date;
  readonly lastUsedAt?: Date;
  readonly revokedAt?: Date;
}

async function seedKey(
  { owner }: Harness,
  values: StoredApiKey = {},
): Promise<{ id: string; raw: string }> {
  const id = generateId();
  const raw = `sk_${id}`;
  await owner.db.orm.public.ApiKey.create({
    id,
    organizationId: ORG,
    name: 'CI bot',
    prefix: 'sk_12345678',
    keyHash: hashApiKey(raw),
    scopes: SCOPES,
    createdById: OWNER,
    ...values,
  });
  return { id, raw };
}

describe('API keys', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [AuthorizationModule, ApiKeysModule],
      prisma: PrismaService,
    });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    await harness.reset();
    await seedMembers(harness);
  });

  const issue = (input: Partial<CreateApiKeyInput> = {}) =>
    harness.inOrganization(ORG, () =>
      harness.execute(
        new CreateApiKeyCommand({
          organizationId: ORG,
          userId: OWNER,
          name: 'CI bot',
          scopes: SCOPES,
          ...input,
        }),
      ),
    );
  const revoke = (id: string) =>
    harness.inOrganization(ORG, () => harness.execute(new RevokeApiKeyCommand(ORG, OWNER, id)));
  const list = (filters: ListApiKeysFilters = {}, limit = 10) =>
    harness.inOrganization(ORG, () => harness.query(new ListApiKeysQuery(ORG, limit, filters)));
  const authenticate = (raw: string) => harness.execute(new AuthenticateApiKeyCommand(raw));
  const storedKey = (id: string) => harness.owner.db.orm.public.ApiKey.where({ id }).firstOrThrow();
  const countKeys = () =>
    harness.owner.db.orm.public.ApiKey.aggregate((rows) => ({ total: rows.count() })).then(
      ({ total }) => total,
    );

  describe('issue', () => {
    it('returns the raw key one time and stores only its digest', async () => {
      const expiresAt = new Date(Date.now() + MINUTE_MS);

      const { key, ...issued } = await issue({ expiresAt });

      expect(issued).toMatchObject({
        name: 'CI bot',
        prefix: key.slice(0, 11),
        scopes: SCOPES,
        createdById: OWNER,
        expiresAt,
        lastUsedAt: null,
        revokedAt: null,
      });
      const stored = await storedKey(issued.id);
      expect(stored).toMatchObject({ ...issued, organizationId: ORG, keyHash: hashApiKey(key) });
      expect(JSON.stringify([stored, await harness.reportedEvents('api_keys')])).not.toContain(key);
    });

    it('reports the key', async () => {
      const issued = await issue();

      const reported = await harness.reportedEvents('api_keys');
      expect(reported).toMatchObject([
        { eventType: DOMAIN_EVENTS.API_KEYS_ISSUED, aggregateId: issued.id, organizationId: ORG },
      ]);
      expect(apiKeyIssuedPayloadSchema.parse(reported[0].payload)).toEqual({
        userId: OWNER,
        name: 'CI bot',
        scopes: SCOPES,
        expiresAt: null,
      });
    });

    it('limits the scopes to the permissions of the issuer in the organization', async () => {
      await harness.owner.db.orm.public.Member.create({
        organizationId: ORG,
        userId: MEMBER,
        role: SYSTEM_ROLES.MEMBER,
      });
      const scopes = [PERMISSIONS.ORGANIZATION_DELETE];

      await expect(issue({ userId: MEMBER, scopes })).rejects.toMatchObject({
        code: 'api_key_scope_exceeds_grant',
      });
      await expect(issue({ userId: OWNER, scopes })).rejects.toMatchObject({
        code: 'api_key_scope_not_available',
      });
      expect(await countKeys()).toBe(0);
    });

    it.each([
      {
        kind: 'membership',
        remove: () =>
          harness.owner.writeTarget().orm.public.Member.where({ userId: OWNER }).deleteAndCount(),
      },
      {
        kind: 'account',
        remove: () =>
          harness.owner.writeTarget().orm.public.User.where({ id: OWNER }).deleteFirst(),
      },
      {
        kind: 'organization',
        remove: () =>
          harness.owner.writeTarget().orm.public.Organization.where({ id: ORG }).deleteFirst(),
      },
    ])('refuses an issuer whose $kind is deleted at the same time', async ({ remove }) => {
      await expect(harness.loseRaceTo(remove, () => issue())).rejects.toMatchObject({
        kind: 'forbidden',
        violations: [{ path: 'organizationId' }],
      });
      expect(await countKeys()).toBe(0);
      expect(await harness.reportedEvents('api_keys')).toEqual([]);
    });

    it('leaves no live key when the last member goes before the key is committed', async () => {
      const { owner } = harness;

      const { issuing, leaving } = await owner.transaction(async () => {
        const client = owner.writeTarget();
        await client.execute(client.raw.sql`LOCK TABLE outbox_events`.affectedCount().build());
        const issuing = issue();
        await harness.untilLockWaits(1);
        const leaving = owner.db.orm.public.Member.where({ organizationId: ORG })
          .deleteAndCount()
          .then();
        await harness.untilLockWaits(2);
        return { issuing: () => issuing, leaving: () => leaving };
      });

      const { id } = await issuing();
      await leaving();
      expect((await storedKey(id)).revokedAt).toBeInstanceOf(Date);
    });
  });

  describe('authenticate', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('identifies the key and records its use', async () => {
      const { id, raw } = await seedKey(harness);

      expect(await authenticate(raw)).toEqual({
        apiKeyId: id,
        organizationId: ORG,
        scopes: SCOPES,
      });
      await vi.waitFor(async () => expect((await storedKey(id)).lastUsedAt).toBeInstanceOf(Date));
    });

    it('moves the recorded use one time per minute', async () => {
      const recent = new Date(Date.now() - MINUTE_MS / 2);
      const old = new Date(Date.now() - MINUTE_MS);
      const usedRecently = await seedKey(harness, { lastUsedAt: recent });
      const usedBefore = await seedKey(harness, { lastUsedAt: old });

      await authenticate(usedRecently.raw);
      await authenticate(usedBefore.raw);

      await vi.waitFor(async () =>
        expect((await storedKey(usedBefore.id)).lastUsedAt).not.toEqual(old),
      );
      expect((await storedKey(usedRecently.id)).lastUsedAt).toEqual(recent);
    });

    it('keeps the use that another request records at the same time', async () => {
      const { owner } = harness;
      const { id, raw } = await seedKey(harness);
      const recorded = new Date(Date.now() - MINUTE_MS / 2);

      const { renamed } = await owner.transaction(async () => {
        await owner
          .writeTarget()
          .orm.public.ApiKey.where({ id })
          .updateFirst({ lastUsedAt: recorded });
        await authenticate(raw);
        await harness.untilLockWaits(1);
        const renaming = owner.db.orm.public.ApiKey.where({ id })
          .updateFirst({ name: 'Next' })
          .then();
        await harness.untilLockWaits(2);
        return { renamed: () => renaming };
      });

      expect((await renamed())?.lastUsedAt).toEqual(recorded);
    });

    it.each([
      { kind: 'a revoked', values: { revokedAt: new Date('2026-01-01') } },
      { kind: 'an expired', values: { expiresAt: new Date('2026-01-01') } },
    ])('refuses $kind key', async ({ values }) => {
      const { raw } = await seedKey(harness, values);

      expect(await authenticate(raw)).toBeNull();
    });

    it('refuses an unknown key', async () => {
      const { raw } = await seedKey(harness);

      expect(await authenticate(`${raw}x`)).toBeNull();
    });

    it('does not wait for the record of the use', async () => {
      const { owner } = harness;
      const { id, raw } = await seedKey(harness);

      await owner.transaction(async (tx) => {
        await tx.orm.public.ApiKey.where({ id }).forUpdate().first();

        await expect(authenticate(raw)).resolves.not.toBeNull();
      });
    });

    describe('when the database refuses', () => {
      afterEach(() => harness.sql('GRANT SELECT, UPDATE ON api_keys TO api_user'));

      it('the record of the use, accepts the key and warns without the raw key', async () => {
        const { id, raw } = await seedKey(harness);
        await harness.sql('REVOKE UPDATE ON api_keys FROM api_user');
        const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

        await expect(authenticate(raw)).resolves.not.toBeNull();

        await vi.waitFor(() =>
          expect(warn).toHaveBeenCalledWith(
            { err: expect.any(Error), apiKeyId: id },
            'Failed to record API key last-used timestamp',
          ),
        );
        expect(JSON.stringify(warn.mock.calls)).not.toContain(raw);
      });

      it('the lookup, fails and does not report a refused key', async () => {
        const { raw } = await seedKey(harness);
        await harness.sql('REVOKE SELECT ON api_keys FROM api_user');

        await expect(authenticate(raw)).rejects.toThrow();
      });
    });
  });

  describe('revoke', () => {
    it('stores and reports the revocation one time', async () => {
      const { id } = await seedKey(harness);

      await revoke(id);
      const { revokedAt } = await storedKey(id);
      await revoke(id);

      expect(revokedAt).toBeInstanceOf(Date);
      expect((await storedKey(id)).revokedAt).toEqual(revokedAt);
      const reported = await harness.reportedEvents('api_keys');
      expect(reported).toMatchObject([
        { eventType: DOMAIN_EVENTS.API_KEYS_REVOKED, aggregateId: id, organizationId: ORG },
      ]);
      expect(apiKeyRevokedPayloadSchema.parse(reported[0].payload)).toEqual({ userId: OWNER });
    });

    it('answers not_found for a key of another organization and keeps it live', async () => {
      const { id } = await seedKey(harness, { organizationId: OTHER_ORG });

      await expect(revoke(id)).rejects.toMatchObject({
        kind: 'not_found',
        code: 'api_key_not_found',
        violations: [{ path: 'id' }],
      });
      expect((await storedKey(id)).revokedAt).toBeNull();
    });
  });

  describe('list', () => {
    it('returns the live keys of the organization without a secret, newest first', async () => {
      const older = await seedKey(harness, { createdAt: new Date('2026-08-01') });
      const newer = await seedKey(harness, { createdAt: new Date('2026-08-02') });
      await seedKey(harness, { revokedAt: new Date() });
      await seedKey(harness, { organizationId: OTHER_ORG });

      const page = await list();

      expect(page.hasMore).toBe(false);
      expect(page.data).toEqual([
        {
          id: newer.id,
          name: 'CI bot',
          prefix: 'sk_12345678',
          scopes: SCOPES,
          createdById: OWNER,
          lastUsedAt: null,
          expiresAt: null,
          revokedAt: null,
          createdAt: new Date('2026-08-02'),
        },
        expect.objectContaining({ id: older.id }),
      ]);
    });

    it('includes revoked keys on request', async () => {
      const { id } = await seedKey(harness, { revokedAt: new Date() });

      expect((await list({ includeRevoked: true })).data).toMatchObject([{ id }]);
    });

    it('continues after the cursor when all keys have the same time', async () => {
      const createdAt = new Date('2026-08-01');
      const keys = [
        await seedKey(harness, { createdAt }),
        await seedKey(harness, { createdAt }),
        await seedKey(harness, { createdAt }),
      ];

      const first = await list({}, 2);
      const second = await list({ startingAfter: first.lastCursor ?? undefined }, 2);

      expect(first).toMatchObject({
        hasMore: true,
        data: [{ id: keys[2].id }, { id: keys[1].id }],
      });
      expect(second).toMatchObject({ hasMore: false, data: [{ id: keys[0].id }] });
    });

    it('rejects a malformed cursor', async () => {
      await expect(list({ startingAfter: 'bad!' })).rejects.toMatchObject({ kind: 'malformed' });
    });
  });
});

describe('API keys with a replica that is behind', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [AuthorizationModule, ApiKeysModule],
      prisma: PrismaService,
      replica: 'stale',
    });
    await seedMembers(harness);
  });

  afterAll(() => harness?.close());

  it('accepts and lists a new key immediately', async () => {
    const { id, raw } = await seedKey(harness);

    const identity = await harness.execute(new AuthenticateApiKeyCommand(raw));
    const page = await harness.inOrganization(ORG, () =>
      harness.query(new ListApiKeysQuery(ORG, 10)),
    );

    expect(identity).toMatchObject({ apiKeyId: id });
    expect(page.data).toMatchObject([{ id }]);
  });
});
