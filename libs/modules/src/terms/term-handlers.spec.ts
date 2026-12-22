import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainException } from '@nestjs-fastify-nx/core';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import { Term, TERM_TYPE } from './term.entity';
import type { TermRepositoryPort } from './term-repository.port';
import { InMemoryTermRepository } from './in-memory-term-repository';
import { GetLatestTermHandler } from './get-latest-term';
import { GetLatestTermQuery } from './get-latest-term';
import { ListMyTermAcceptancesHandler } from './list-my-term-acceptances';
import { ListMyTermAcceptancesQuery } from './list-my-term-acceptances';
import { CreateTermHandler } from './create-term';
import { CreateTermCommand } from './create-term';
import { PublishTermHandler } from './publish-term';
import { PublishTermCommand } from './publish-term';
import { AcceptTermHandler } from './accept-term';
import { AcceptTermCommand } from './accept-term';
import { termCreatedPayloadSchema, termPublishedPayloadSchema } from './contract';

const USER_ID = '019dd1a5-9235-70db-8d57-54ef91300001';

const prismaDouble = {
  transaction: (fn: () => Promise<unknown>) => fn(),
} as unknown as PrismaService;

function eventsDouble() {
  return { publish: vi.fn(), publishAll: vi.fn() };
}

function bindAll(repository: InMemoryTermRepository): TermRepositoryPort {
  return {
    findPublished: (page) => repository.findPublished(page),
    findDrafts: (page) => repository.findDrafts(page),
    findLatestPublished: (type) => repository.findLatestPublished(type),
    findById: (id) => repository.findById(id),
    create: (term) => repository.create(term),
    publish: (id, publishedAt) => repository.publish(id, publishedAt),
    recordAcceptance: (input) => repository.recordAcceptance(input),
    findAcceptances: (userId) => repository.findAcceptances(userId),
  };
}

describe('Term entity', () => {
  it('rejects a malformed version label', () => {
    expect(() =>
      Term.create({ type: TERM_TYPE.TERMS_OF_SERVICE, version: '-nope', content: 'body' }),
    ).toThrow(DomainException);
  });

  it('keeps the original publication date when published twice', () => {
    const first = new Date('2026-08-01T00:00:00.000Z');
    const term = Term.create({
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'body',
      publishedAt: first,
    });

    expect(term.publishedAtOrNow(new Date('2026-09-01T00:00:00.000Z')).publishedAt).toEqual(first);
  });
});

describe('term handlers', () => {
  let repository: InMemoryTermRepository;
  let events: ReturnType<typeof eventsDouble>;

  beforeEach(() => {
    repository = new InMemoryTermRepository();
    events = eventsDouble();
  });

  it('creates a draft that is not published', async () => {
    const created = await new CreateTermHandler(repository, prismaDouble, events).execute(
      new CreateTermCommand({
        userId: USER_ID,
        type: TERM_TYPE.TERMS_OF_SERVICE,
        version: 'v1',
        content: 'body',
      }),
    );

    expect(created.publishedAt).toBeNull();
  });

  it('creates and publishes in one call when asked', async () => {
    const created = await new CreateTermHandler(repository, prismaDouble, events).execute(
      new CreateTermCommand({
        userId: USER_ID,
        type: TERM_TYPE.PRIVACY_POLICY,
        version: 'v1',
        content: 'body',
        publish: true,
      }),
    );

    expect(created.publishedAt).toBeInstanceOf(Date);
    const [event] = events.publish.mock.calls[0];
    expect(event).toMatchObject({
      eventType: DOMAIN_EVENTS.TERMS_CREATED,
      aggregateId: created.id,
      organizationId: null,
    });
    expect(termCreatedPayloadSchema.parse(event.payload)).toEqual({
      userId: USER_ID,
      type: TERM_TYPE.PRIVACY_POLICY,
      version: 'v1',
      publishedAt: created.publishedAt?.toISOString(),
    });
  });

  it('answers not_found when no version of a type is published', async () => {
    const execute = new GetLatestTermHandler(repository).execute(
      new GetLatestTermQuery(TERM_TYPE.COOKIE_POLICY),
    );

    await expect(execute).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('publishes a draft', async () => {
    const term = Term.create({
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'body',
    });
    repository.seed(term);

    const published = await new PublishTermHandler(repository, prismaDouble, events).execute(
      new PublishTermCommand(USER_ID, term.id),
    );

    expect(published.publishedAt).toBeInstanceOf(Date);
    expect((await repository.findById(term.id))?.isPublished).toBe(true);
    const [event] = events.publish.mock.calls[0];
    expect(event).toMatchObject({
      eventType: DOMAIN_EVENTS.TERMS_PUBLISHED,
      aggregateId: term.id,
      organizationId: null,
    });
    expect(termPublishedPayloadSchema.parse(event.payload)).toMatchObject({
      userId: USER_ID,
      publishedAt: published.publishedAt?.toISOString(),
    });
  });

  it('reports the stored date when a concurrent publish won the compare-and-set', async () => {
    const draft = Term.create({
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'body',
    });
    repository.seed(draft);
    const winnerPublishedAt = new Date('2026-08-01T00:00:00.000Z');
    const racingRepository: TermRepositoryPort = {
      ...bindAll(repository),
      publish: async (id, publishedAt) => {
        await repository.publish(id, winnerPublishedAt);
        expect(publishedAt).not.toEqual(winnerPublishedAt);
        return false;
      },
    };

    const published = await new PublishTermHandler(racingRepository, prismaDouble, events).execute(
      new PublishTermCommand(USER_ID, draft.id),
    );

    expect(published.publishedAt).toEqual(winnerPublishedAt);
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('answers not_found when publishing an unknown id', async () => {
    const execute = new PublishTermHandler(repository, prismaDouble, events).execute(
      new PublishTermCommand(USER_ID, generateId()),
    );

    await expect(execute).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('records an acceptance of a published version', async () => {
    const term = Term.create({
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'body',
      publishedAt: new Date(),
    });
    repository.seed(term);

    await new AcceptTermHandler(repository).execute(
      new AcceptTermCommand(USER_ID, term.id, '203.0.113.7'),
    );

    const acceptances = await new ListMyTermAcceptancesHandler(repository).execute(
      new ListMyTermAcceptancesQuery(USER_ID),
    );
    expect(acceptances.data).toHaveLength(1);
    expect(acceptances.data[0].version).toBe('v1');
  });

  it('refuses to accept an unpublished version', async () => {
    const term = Term.create({
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'draft',
      content: 'body',
    });
    repository.seed(term);

    const execute = new AcceptTermHandler(repository).execute(
      new AcceptTermCommand(USER_ID, term.id, null),
    );

    await expect(execute).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('answers not_found when accepting an unknown version', async () => {
    const execute = new AcceptTermHandler(repository).execute(
      new AcceptTermCommand(USER_ID, generateId(), null),
    );

    await expect(execute).rejects.toMatchObject({ kind: 'not_found' });
  });
});
