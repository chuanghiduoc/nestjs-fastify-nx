import { Inject } from '@nestjs/common';
import { Query, QueryHandler, type IQueryHandler } from '@nestjs/cqrs';
import { invalidCursorProblem } from '@nestjs-fastify-nx/contracts';
import { decodeStartingAfter } from '@nestjs-fastify-nx/core';
import { lastCursorOf } from '@nestjs-fastify-nx/shared';
import { TERM_REPOSITORY, type TermRepositoryPort } from './term-repository.port';
import { toTermDto, type TermDto } from './term.types';

export interface ListDraftTermsResult {
  data: TermDto[];
  hasMore: boolean;
  lastCursor: string | null;
}

export class ListDraftTermsQuery extends Query<ListDraftTermsResult> {
  constructor(
    readonly limit: number,
    readonly startingAfter?: string,
  ) {
    super();
  }
}

@QueryHandler(ListDraftTermsQuery)
export class ListDraftTermsHandler implements IQueryHandler<
  ListDraftTermsQuery,
  ListDraftTermsResult
> {
  constructor(@Inject(TERM_REPOSITORY) private readonly terms: TermRepositoryPort) {}

  async execute(query: ListDraftTermsQuery): Promise<ListDraftTermsResult> {
    const { items, hasMore } = await this.terms.findDrafts({
      startingAfter: decodeStartingAfter(query.startingAfter, invalidCursorProblem()),
      limit: query.limit,
    });

    return { data: items.map(toTermDto), hasMore, lastCursor: lastCursorOf(items) };
  }
}
