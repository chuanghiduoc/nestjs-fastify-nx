import { Inject } from '@nestjs/common';
import { Query, QueryHandler, type IQueryHandler } from '@nestjs/cqrs';
import { invalidCursorProblem } from '@nestjs-fastify-nx/contracts';
import { decodeStartingAfter } from '@nestjs-fastify-nx/core';
import { encodeCursor } from '@nestjs-fastify-nx/shared';
import { TERM_REPOSITORY, type TermRepositoryPort } from './term-repository.port';
import { toTermDto, type TermDto } from './term.types';

export interface ListPublishedTermsResult {
  data: TermDto[];
  hasMore: boolean;
  lastCursor: string | null;
}

export class ListPublishedTermsQuery extends Query<ListPublishedTermsResult> {
  constructor(
    readonly limit: number,
    readonly startingAfter?: string,
  ) {
    super();
  }
}

@QueryHandler(ListPublishedTermsQuery)
export class ListPublishedTermsHandler implements IQueryHandler<
  ListPublishedTermsQuery,
  ListPublishedTermsResult
> {
  constructor(@Inject(TERM_REPOSITORY) private readonly terms: TermRepositoryPort) {}

  async execute(query: ListPublishedTermsQuery): Promise<ListPublishedTermsResult> {
    const { items, hasMore } = await this.terms.findPublished({
      startingAfter: decodeStartingAfter(query.startingAfter, invalidCursorProblem()),
      limit: query.limit,
    });
    const last = items.at(-1);
    const lastCursor = last?.publishedAt ? encodeCursor(last.publishedAt, last.id) : null;

    return { data: items.map(toTermDto), hasMore, lastCursor };
  }
}
