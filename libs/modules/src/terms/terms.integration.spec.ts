import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { AcceptTermCommand } from './accept-term';
import { termCreatedPayloadSchema, termPublishedPayloadSchema } from './contract';
import { CreateTermCommand, type CreateTermInput } from './create-term';
import { GetLatestTermQuery } from './get-latest-term';
import { ListDraftTermsQuery } from './list-draft-terms';
import { ListMyTermAcceptancesQuery } from './list-my-term-acceptances';
import { ListPublishedTermsQuery } from './list-published-terms';
import { PublishTermCommand } from './publish-term';
import { TERM_TYPE, type TermType } from './term.entity';
import { TermsModule } from './terms.module';

const USER = generateId();
const OTHER_USER = generateId();
const PUBLISHED_AT = new Date('2026-04-01');

type Harness = ModuleHarness<PrismaService>;

async function seedUsers({ owner }: Harness): Promise<void> {
  await owner.db.orm.public.User.createAll(
    [USER, OTHER_USER].map((id) => ({
      id,
      email: `${id}@test.local`,
      name: 'Member',
      updatedAt: new Date(),
    })),
  );
}

interface StoredTerm {
  readonly type?: TermType;
  readonly createdAt?: Date;
  readonly publishedAt?: Date;
}

async function seedTerm({ owner }: Harness, values: StoredTerm = {}): Promise<string> {
  const id = generateId();
  await owner.db.orm.public.Term.create({
    id,
    type: TERM_TYPE.TERMS_OF_SERVICE,
    version: id,
    content: 'body',
    ...values,
  });
  return id;
}

describe('terms', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({ imports: [TermsModule], prisma: PrismaService });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    await harness.reset();
    await seedUsers(harness);
  });

  const create = (input: Partial<CreateTermInput> = {}) =>
    harness.execute(
      new CreateTermCommand({
        userId: USER,
        type: TERM_TYPE.PRIVACY_POLICY,
        version: 'v1',
        content: 'body',
        ...input,
      }),
    );
  const publish = (id: string) => harness.execute(new PublishTermCommand(USER, id));
  const accept = (id: string, ipAddress: string | null = null) =>
    harness.execute(new AcceptTermCommand(USER, id, ipAddress));
  const storedTerm = (id: string) => harness.owner.db.orm.public.Term.where({ id }).firstOrThrow();

  describe('create', () => {
    it('stores a draft and reports it', async () => {
      const created = await create();

      expect(created).toMatchObject({ type: 'privacy_policy', version: 'v1', publishedAt: null });
      expect(await storedTerm(created.id)).toMatchObject({
        type: 'privacy_policy',
        version: 'v1',
        content: 'body',
        publishedAt: null,
      });
      const [event] = await harness.reportedEvents('terms');
      expect(event).toMatchObject({
        eventType: DOMAIN_EVENTS.TERMS_CREATED,
        aggregateId: created.id,
        organizationId: null,
      });
      expect(termCreatedPayloadSchema.parse(event.payload)).toEqual({
        userId: USER,
        type: 'privacy_policy',
        version: 'v1',
        publishedAt: null,
      });
    });

    it('publishes in the same call on request', async () => {
      const created = await create({ publish: true });

      expect(created.publishedAt).toBeInstanceOf(Date);
      expect((await storedTerm(created.id)).publishedAt).toEqual(created.publishedAt);
      const [event] = await harness.reportedEvents('terms');
      expect(event.payload).toMatchObject({ publishedAt: created.publishedAt?.toISOString() });
    });

    it('refuses a version that the type already has and reports nothing for it', async () => {
      await create();

      await expect(create({ content: 'other body' })).rejects.toMatchObject({
        kind: 'conflict',
        code: 'term_version_taken',
      });
      expect(await harness.reportedEvents('terms')).toHaveLength(1);
      await expect(create({ type: TERM_TYPE.COOKIE_POLICY })).resolves.toBeDefined();
    });
  });

  describe('publish', () => {
    it('stores the publication time and reports it one time', async () => {
      const id = await seedTerm(harness);

      const published = await publish(id);
      const repeated = await publish(id);

      expect(published.publishedAt).toBeInstanceOf(Date);
      expect(repeated.publishedAt).toEqual(published.publishedAt);
      expect((await storedTerm(id)).publishedAt).toEqual(published.publishedAt);
      const reported = await harness.reportedEvents('terms');
      expect(reported).toMatchObject([
        { eventType: DOMAIN_EVENTS.TERMS_PUBLISHED, aggregateId: id, organizationId: null },
      ]);
      expect(termPublishedPayloadSchema.parse(reported[0].payload)).toEqual({
        userId: USER,
        type: 'terms_of_service',
        version: id,
        publishedAt: published.publishedAt?.toISOString(),
      });
    });

    it('answers with the stored time when another request publishes first', async () => {
      const id = await seedTerm(harness);

      const published = await harness.loseRaceTo(
        () =>
          harness.owner
            .writeTarget()
            .orm.public.Term.where({ id })
            .updateFirst({ publishedAt: PUBLISHED_AT }),
        () => publish(id),
      );

      expect(published.publishedAt).toEqual(PUBLISHED_AT);
      expect(await harness.reportedEvents('terms')).toEqual([]);
    });

    it('answers not_found for a term that is deleted at the same time', async () => {
      const id = await seedTerm(harness);

      const outcome = harness.loseRaceTo(
        () => harness.owner.writeTarget().orm.public.Term.where({ id }).deleteFirst(),
        () => publish(id),
      );

      await expect(outcome).rejects.toMatchObject({ kind: 'not_found' });
    });

    it('answers not_found for an unknown id', async () => {
      await expect(publish(generateId())).rejects.toMatchObject({
        kind: 'not_found',
        code: 'term_not_found',
      });
    });
  });

  describe('list', () => {
    it('separates published terms from drafts, newest first', async () => {
      const older = await seedTerm(harness, { publishedAt: new Date('2026-03-01') });
      const newer = await seedTerm(harness, { publishedAt: new Date('2026-03-02') });
      const olderDraft = await seedTerm(harness, { createdAt: new Date('2026-01-01') });
      const newerDraft = await seedTerm(harness, { createdAt: new Date('2026-01-02') });

      const published = await harness.query(new ListPublishedTermsQuery(10));
      const drafts = await harness.query(new ListDraftTermsQuery(10));

      expect(published.data.map(({ id }) => id)).toEqual([newer, older]);
      expect(drafts.data.map(({ id }) => id)).toEqual([newerDraft, olderDraft]);
      expect([published.hasMore, drafts.hasMore]).toEqual([false, false]);
    });

    it.each([
      {
        kind: 'published',
        values: { publishedAt: PUBLISHED_AT },
        page: (cursor?: string) => new ListPublishedTermsQuery(2, cursor),
      },
      {
        kind: 'draft',
        values: { createdAt: PUBLISHED_AT },
        page: (cursor?: string) => new ListDraftTermsQuery(2, cursor),
      },
    ])('continues after the cursor when $kind terms have the same time', async (listing) => {
      const ids = [
        await seedTerm(harness, listing.values),
        await seedTerm(harness, listing.values),
        await seedTerm(harness, listing.values),
      ];

      const first = await harness.query(listing.page());
      const second = await harness.query(listing.page(first.lastCursor ?? undefined));

      expect(first).toMatchObject({ hasMore: true, data: [{ id: ids[2] }, { id: ids[1] }] });
      expect(second).toMatchObject({ hasMore: false, data: [{ id: ids[0] }] });
    });

    it('continues with terms that were published before the cursor', async () => {
      const older = await seedTerm(harness, { publishedAt: new Date('2026-03-01') });
      await seedTerm(harness, { publishedAt: new Date('2026-03-02') });

      const first = await harness.query(new ListPublishedTermsQuery(1));
      const second = await harness.query(
        new ListPublishedTermsQuery(1, first.lastCursor ?? undefined),
      );

      expect(second.data).toMatchObject([{ id: older }]);
    });

    it('has no cursor when it has no terms', async () => {
      const empty = { data: [], hasMore: false, lastCursor: null };

      expect(await harness.query(new ListPublishedTermsQuery(10))).toEqual(empty);
      expect(await harness.query(new ListDraftTermsQuery(10))).toEqual(empty);
    });

    it.each([new ListPublishedTermsQuery(10, 'bad!'), new ListDraftTermsQuery(10, 'bad!')])(
      'rejects a malformed cursor',
      async (query) => {
        await expect(harness.query(query)).rejects.toMatchObject({ kind: 'malformed' });
      },
    );
  });

  describe('latest', () => {
    const latest = () => harness.query(new GetLatestTermQuery(TERM_TYPE.COOKIE_POLICY));

    it('returns the newest published version of the type', async () => {
      const type = TERM_TYPE.COOKIE_POLICY;
      await seedTerm(harness, { type, publishedAt: new Date('2026-03-01') });
      await seedTerm(harness, { type, publishedAt: PUBLISHED_AT });
      const expected = await seedTerm(harness, { type, publishedAt: PUBLISHED_AT });
      await seedTerm(harness, { type });
      await seedTerm(harness, { publishedAt: new Date('2026-05-01') });

      expect(await latest()).toMatchObject({ id: expected, publishedAt: PUBLISHED_AT });
    });

    it('answers not_found while the type has only a draft', async () => {
      await seedTerm(harness, { type: TERM_TYPE.COOKIE_POLICY });

      await expect(latest()).rejects.toMatchObject({ kind: 'not_found' });
    });
  });

  describe('accept', () => {
    const acceptances = () => harness.query(new ListMyTermAcceptancesQuery(USER));
    const storedAcceptances = () => harness.owner.db.orm.public.TermAcceptance.all();

    it('keeps the first acceptance of a version', async () => {
      const id = await seedTerm(harness, { publishedAt: PUBLISHED_AT });

      await accept(id, '203.0.113.9');
      const first = await storedAcceptances();
      await accept(id, '203.0.113.10');

      expect(first).toMatchObject([{ termId: id, userId: USER, ipAddress: '203.0.113.9' }]);
      expect(await storedAcceptances()).toEqual(first);
    });

    it('lists the acceptances of the caller only, newest first', async () => {
      const older = await seedTerm(harness, { publishedAt: PUBLISHED_AT });
      const newer = await seedTerm(harness, { publishedAt: PUBLISHED_AT });
      await harness.owner.db.orm.public.TermAcceptance.createAll([
        { termId: older, userId: USER, acceptedAt: new Date('2026-05-01') },
        { termId: newer, userId: USER, acceptedAt: new Date('2026-05-02') },
        { termId: newer, userId: OTHER_USER },
      ]);

      expect(await acceptances()).toEqual({
        data: [
          {
            termId: newer,
            type: 'terms_of_service',
            version: newer,
            acceptedAt: new Date('2026-05-02'),
          },
          expect.objectContaining({ termId: older }),
        ],
      });
    });

    it('succeeds when a request at the same time accepts first', async () => {
      const id = await seedTerm(harness, { publishedAt: PUBLISHED_AT });
      const acceptedAt = new Date('2026-05-01');

      await harness.loseRaceTo(
        () =>
          harness.owner
            .writeTarget()
            .orm.public.TermAcceptance.create({ termId: id, userId: USER, acceptedAt }),
        () => accept(id),
      );

      expect(await storedAcceptances()).toMatchObject([{ acceptedAt }]);
    });

    it('refuses a draft with a conflict that can be retried', async () => {
      const id = await seedTerm(harness);

      await expect(accept(id)).rejects.toMatchObject({
        kind: 'conflict',
        code: 'term_not_published',
        permanent: false,
      });
      expect(await storedAcceptances()).toEqual([]);
    });

    it('answers not_found for an unknown id', async () => {
      await expect(accept(generateId())).rejects.toMatchObject({ kind: 'not_found' });
    });

    it('stays after the account is deleted', async () => {
      const id = await seedTerm(harness, { publishedAt: PUBLISHED_AT });
      await accept(id);

      await harness.owner.db.orm.public.User.where({ id: USER }).deleteFirst();

      expect(await storedAcceptances()).toMatchObject([{ termId: id, userId: null }]);
    });
  });
});

describe('terms with a replica that is behind', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [TermsModule],
      prisma: PrismaService,
      replica: 'stale',
    });
    await seedUsers(harness);
  });

  afterAll(() => harness?.close());

  it('lists, publishes and accepts a new version immediately', async () => {
    const id = await seedTerm(harness);

    expect((await harness.query(new ListDraftTermsQuery(10))).data).toMatchObject([{ id }]);
    await harness.execute(new PublishTermCommand(USER, id));
    await expect(harness.execute(new AcceptTermCommand(USER, id, null))).resolves.toBeUndefined();
  });
});
