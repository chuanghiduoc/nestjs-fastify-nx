import { Inject } from '@nestjs/common';
import { Query, QueryHandler, type IQueryHandler } from '@nestjs/cqrs';
import { TERM_REPOSITORY, type TermRepositoryPort } from './term-repository.port';
import { toTermDto, type TermDto } from './term.types';

export interface ListDraftTermsResult {
  data: TermDto[];
}

export class ListDraftTermsQuery extends Query<ListDraftTermsResult> {}

@QueryHandler(ListDraftTermsQuery)
export class ListDraftTermsHandler implements IQueryHandler<
  ListDraftTermsQuery,
  ListDraftTermsResult
> {
  constructor(@Inject(TERM_REPOSITORY) private readonly terms: TermRepositoryPort) {}

  async execute(): Promise<ListDraftTermsResult> {
    const drafts = await this.terms.findDrafts();

    return { data: drafts.map(toTermDto) };
  }
}
