import { Inject } from '@nestjs/common';
import { Query, QueryHandler, type IQueryHandler } from '@nestjs/cqrs';
import { decodeStartingAfter } from '@nestjs-fastify-nx/core';
import { invalidCursorProblem } from '@nestjs-fastify-nx/contracts';
import { lastCursorOf } from '@nestjs-fastify-nx/shared';
import {
  FEATURE_FLAG_REPOSITORY,
  type FeatureFlagRepositoryPort,
} from '../../domain/ports/feature-flag-repository.port';
import { toFeatureFlagDto, type FeatureFlagDto } from '../dto/feature-flag.dto';

export interface ListFeatureFlagsResult {
  data: FeatureFlagDto[];
  hasMore: boolean;
  lastCursor: string | null;
}

export class ListFeatureFlagsQuery extends Query<ListFeatureFlagsResult> {
  constructor(
    readonly organizationId: string,
    readonly limit: number,
    readonly startingAfter?: string,
  ) {
    super();
  }
}

@QueryHandler(ListFeatureFlagsQuery)
export class ListFeatureFlagsHandler implements IQueryHandler<
  ListFeatureFlagsQuery,
  ListFeatureFlagsResult
> {
  constructor(@Inject(FEATURE_FLAG_REPOSITORY) private readonly flags: FeatureFlagRepositoryPort) {}

  async execute(query: ListFeatureFlagsQuery): Promise<ListFeatureFlagsResult> {
    const { items, hasMore } = await this.flags.findAllCursor({
      organizationId: query.organizationId,
      startingAfter: decodeStartingAfter(query.startingAfter, invalidCursorProblem()),
      limit: query.limit,
    });

    const data: FeatureFlagDto[] = items.map(toFeatureFlagDto);

    return { data, hasMore, lastCursor: lastCursorOf(items) };
  }
}
