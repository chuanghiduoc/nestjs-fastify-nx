import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import {
  CreateFeatureFlagCommand,
  type CreateFeatureFlagInput,
} from './application/commands/create-feature-flag';
import { DeleteFeatureFlagCommand } from './application/commands/delete-feature-flag';
import {
  UpdateFeatureFlagCommand,
  type UpdateFeatureFlagInput,
} from './application/commands/update-feature-flag';
import { EvaluateFeatureFlagsQuery } from './application/queries/evaluate-feature-flags';
import { ListFeatureFlagsQuery } from './application/queries/list-feature-flags';
import {
  featureFlagCreatedPayloadSchema,
  featureFlagDeletedPayloadSchema,
  featureFlagUpdatedPayloadSchema,
} from './contract';
import { MAX_FLAGS_PER_ORGANIZATION } from './domain/entities/feature-flag.entity';
import { FeatureFlagsModule } from './feature-flags.module';

const ORG = generateId();
const OTHER_ORG = generateId();
const USER = generateId();
const SUBJECT = generateId();

type Harness = ModuleHarness<PrismaService>;

async function seedOrganizations({ owner }: Harness): Promise<void> {
  await owner.db.orm.public.Organization.createAll([
    { id: ORG, name: 'First', slug: 'first' },
    { id: OTHER_ORG, name: 'Second', slug: 'second' },
  ]);
}

interface StoredFlag {
  readonly organizationId?: string;
  readonly key?: string;
  readonly enabled?: boolean;
  readonly createdAt?: Date;
}

async function seedFlag({ owner }: Harness, values: StoredFlag = {}): Promise<string> {
  const id = generateId();
  await owner.db.orm.public.FeatureFlag.create({
    id,
    organizationId: ORG,
    key: `flag-${id}`,
    description: 'before',
    rolloutPercentage: 40,
    ...values,
  });
  return id;
}

describe('feature flags', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({ imports: [FeatureFlagsModule], prisma: PrismaService });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    await harness.reset();
    await seedOrganizations(harness);
  });

  const create = (key: string, input: Partial<CreateFeatureFlagInput> = {}) => {
    const command = { organizationId: ORG, userId: USER, key, ...input };
    return harness.inOrganization(command.organizationId, () =>
      harness.execute(new CreateFeatureFlagCommand(command)),
    );
  };
  const update = (id: string, changes: Partial<UpdateFeatureFlagInput>) =>
    harness.inOrganization(ORG, () =>
      harness.execute(
        new UpdateFeatureFlagCommand({ organizationId: ORG, userId: USER, id, ...changes }),
      ),
    );
  const remove = (id: string) =>
    harness.inOrganization(ORG, () => harness.execute(new DeleteFeatureFlagCommand(ORG, USER, id)));
  const list = (limit = 10, startingAfter?: string) =>
    harness.inOrganization(ORG, () =>
      harness.query(new ListFeatureFlagsQuery(ORG, limit, startingAfter)),
    );
  const storedFlag = (id: string) => harness.owner.db.orm.public.FeatureFlag.where({ id }).first();

  describe('create', () => {
    it('stores the flag and reports it', async () => {
      const created = await create('checkout.new-flow', { description: 'New', enabled: true });

      expect(created).toMatchObject({
        key: 'checkout.new-flow',
        description: 'New',
        enabled: true,
        rolloutPercentage: 100,
      });
      expect(await storedFlag(created.id)).toMatchObject({ ...created, organizationId: ORG });
      const reported = await harness.reportedEvents('feature_flags');
      expect(reported).toMatchObject([
        {
          eventType: DOMAIN_EVENTS.FEATURE_FLAGS_CREATED,
          aggregateId: created.id,
          organizationId: ORG,
        },
      ]);
      expect(featureFlagCreatedPayloadSchema.parse(reported[0].payload)).toEqual({
        userId: USER,
        key: 'checkout.new-flow',
        enabled: true,
        rolloutPercentage: 100,
        description: 'New',
      });
    });

    it('refuses a key that the organization has and reports nothing for it', async () => {
      await create('checkout.new-flow');

      await expect(create('checkout.new-flow')).rejects.toMatchObject({
        kind: 'conflict',
        code: 'feature_flag_key_taken',
      });
      expect(await harness.reportedEvents('feature_flags')).toHaveLength(1);
      await expect(
        create('checkout.new-flow', { organizationId: OTHER_ORG }),
      ).resolves.toBeDefined();
    });

    describe('at the flag limit', () => {
      const fillFlags = (count: number) =>
        harness.owner.db.orm.public.FeatureFlag.createAll(
          Array.from({ length: count }, (_, index) => ({
            organizationId: ORG,
            key: `filler-${index}`,
          })),
        );

      it('refuses one more flag and leaves other organizations alone', async () => {
        await fillFlags(MAX_FLAGS_PER_ORGANIZATION);

        await expect(create('one.more')).rejects.toMatchObject({
          kind: 'conflict',
          code: 'feature_flag_limit_reached',
        });
        await expect(create('one.more', { organizationId: OTHER_ORG })).resolves.toBeDefined();
      });

      it('lets one of two concurrent requests take the last place', async () => {
        await fillFlags(MAX_FLAGS_PER_ORGANIZATION - 1);

        const results = await Promise.allSettled([create('first.flag'), create('second.flag')]);

        expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(
          (
            await harness.owner.db.orm.public.FeatureFlag.where({ organizationId: ORG }).aggregate(
              (rows) => ({ total: rows.count() }),
            )
          ).total,
        ).toBe(MAX_FLAGS_PER_ORGANIZATION);
      });
    });
  });

  describe('list', () => {
    it('returns the flags of the organization, newest first', async () => {
      const older = await seedFlag(harness, { createdAt: new Date('2026-07-01') });
      const newer = await seedFlag(harness, { createdAt: new Date('2026-07-02') });
      await seedFlag(harness, { organizationId: OTHER_ORG });

      expect(await list()).toMatchObject({ hasMore: false, data: [{ id: newer }, { id: older }] });
    });

    it('continues after the cursor when all flags have the same time', async () => {
      const createdAt = new Date('2026-07-01');
      const ids = [
        await seedFlag(harness, { createdAt }),
        await seedFlag(harness, { createdAt }),
        await seedFlag(harness, { createdAt }),
      ];

      const first = await list(2);
      const second = await list(2, first.lastCursor ?? undefined);

      expect(first).toMatchObject({ hasMore: true, data: [{ id: ids[2] }, { id: ids[1] }] });
      expect(second).toMatchObject({ hasMore: false, data: [{ id: ids[0] }] });
    });

    it('rejects a malformed cursor', async () => {
      await expect(list(10, 'bad!')).rejects.toMatchObject({ kind: 'malformed' });
    });
  });

  it('evaluates every flag of the organization for a subject', async () => {
    await create('on.flag', { enabled: true });
    await create('off.flag', { enabled: false });
    await create('other.flag', { enabled: true, organizationId: OTHER_ORG });

    const evaluated = await harness.inOrganization(ORG, () =>
      harness.query(new EvaluateFeatureFlagsQuery(ORG, SUBJECT)),
    );

    expect(evaluated).toEqual({ flags: { 'on.flag': true, 'off.flag': false } });
  });

  describe('update', () => {
    it('changes only the given fields and reports the previous values', async () => {
      const other = await seedFlag(harness);
      const id = await seedFlag(harness, { key: 'checkout.v2' });

      await update(id, { enabled: true });
      await update(id, { rolloutPercentage: 10 });
      const updated = await update(id, { description: null });

      const expected = { enabled: true, rolloutPercentage: 10, description: null };
      expect(updated).toMatchObject({ id, ...expected });
      expect(await storedFlag(id)).toMatchObject({ ...expected, updatedAt: updated.updatedAt });
      expect(await storedFlag(other)).toMatchObject({ enabled: false, description: 'before' });
      const reported = await harness.reportedEvents('feature_flags');
      const change = reported
        .map(({ payload }) => featureFlagUpdatedPayloadSchema.parse(payload))
        .find(({ description }) => description === null);
      expect(change).toEqual({
        userId: USER,
        key: 'checkout.v2',
        previousEnabled: true,
        previousRolloutPercentage: 10,
        ...expected,
      });
      expect(reported[0]).toMatchObject({
        eventType: DOMAIN_EVENTS.FEATURE_FLAGS_UPDATED,
        aggregateId: id,
        organizationId: ORG,
      });
    });

    it.each([
      { kind: 'an empty patch', changes: {} },
      {
        kind: 'the stored values',
        changes: { description: 'before', enabled: false, rolloutPercentage: 40 },
      },
    ])('writes and reports nothing for $kind', async ({ changes }) => {
      const id = await seedFlag(harness);
      const before = await storedFlag(id);

      await expect(update(id, changes)).resolves.toMatchObject({ id, description: 'before' });

      expect(await storedFlag(id)).toEqual(before);
      expect(await harness.reportedEvents('feature_flags')).toEqual([]);
    });

    it('answers a conflict that can be retried when another request changes it first', async () => {
      const id = await seedFlag(harness);

      const outcome = harness.loseRaceTo(
        () =>
          harness.owner
            .writeTarget()
            .orm.public.FeatureFlag.where({ id })
            .updateFirst((row, { fns }) => ({
              rolloutPercentage: 10,
              version: fns.add(row.version, 1),
            })),
        () => update(id, { enabled: true }),
      );

      await expect(outcome).rejects.toMatchObject({
        kind: 'conflict',
        code: 'conflict',
        permanent: false,
      });
      expect(await storedFlag(id)).toMatchObject({ rolloutPercentage: 10, enabled: false });
      expect(await harness.reportedEvents('feature_flags')).toEqual([]);
    });

    it('answers not_found when another request deletes it first', async () => {
      await seedFlag(harness);
      const id = await seedFlag(harness);

      const outcome = harness.loseRaceTo(
        () => harness.owner.writeTarget().orm.public.FeatureFlag.where({ id }).deleteFirst(),
        () => update(id, { enabled: true }),
      );

      await expect(outcome).rejects.toMatchObject({ kind: 'not_found' });
      expect(await harness.reportedEvents('feature_flags')).toEqual([]);
    });

    it('answers not_found for a flag of another organization', async () => {
      const own = await seedFlag(harness);
      const id = await seedFlag(harness, { organizationId: OTHER_ORG });

      await expect(update(id, { enabled: true })).rejects.toMatchObject({
        kind: 'not_found',
        code: 'feature_flag_not_found',
      });
      expect(await storedFlag(id)).toMatchObject({ enabled: false });
      expect(await storedFlag(own)).toMatchObject({ enabled: false });
    });
  });

  describe('delete', () => {
    it('removes only the flag, reports it and answers not_found for a repeat', async () => {
      const other = await seedFlag(harness);
      const id = await seedFlag(harness);

      await remove(id);

      expect(await storedFlag(id)).toBeNull();
      expect(await storedFlag(other)).not.toBeNull();
      await expect(remove(id)).rejects.toMatchObject({ kind: 'not_found' });
      const reported = await harness.reportedEvents('feature_flags');
      expect(reported).toMatchObject([
        { eventType: DOMAIN_EVENTS.FEATURE_FLAGS_DELETED, aggregateId: id, organizationId: ORG },
      ]);
      expect(featureFlagDeletedPayloadSchema.parse(reported[0].payload)).toEqual({ userId: USER });
    });

    it('answers not_found for a flag of another organization and keeps it', async () => {
      const id = await seedFlag(harness, { organizationId: OTHER_ORG });

      await expect(remove(id)).rejects.toMatchObject({ kind: 'not_found' });
      expect(await storedFlag(id)).not.toBeNull();
    });
  });
});

describe('feature flags with a replica that is behind', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [FeatureFlagsModule],
      prisma: PrismaService,
      replica: 'stale',
    });
    await seedOrganizations(harness);
  });

  afterAll(() => harness?.close());

  it('evaluates and updates a new flag immediately', async () => {
    const id = await seedFlag(harness, { key: 'new.flag' });
    const change = { organizationId: ORG, userId: USER, id, enabled: true, rolloutPercentage: 100 };

    await harness.inOrganization(ORG, async () => {
      await harness.execute(new UpdateFeatureFlagCommand(change));

      expect(await harness.query(new EvaluateFeatureFlagsQuery(ORG, SUBJECT))).toEqual({
        flags: { 'new.flag': true },
      });
    });
  });
});
