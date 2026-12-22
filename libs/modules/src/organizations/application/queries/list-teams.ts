import { Query } from '@nestjs/cqrs';

export interface ListTeamsResult {
  data: TeamDto[];
  hasMore: boolean;
  lastCursor: string | null;
}

export interface ListTeamsFilters {
  readonly startingAfter?: string;
  readonly search?: string;
}

export class ListTeamsQuery extends Query<ListTeamsResult> {
  readonly organizationId: string;
  readonly limit: number;
  readonly startingAfter?: string;
  readonly search?: string;

  constructor(organizationId: string, limit: number, filters: ListTeamsFilters = {}) {
    super();
    this.organizationId = organizationId;
    this.limit = limit;
    this.startingAfter = filters.startingAfter;
    this.search = filters.search;
  }
}
import { Inject } from '@nestjs/common';
import { QueryHandler, type IQueryHandler } from '@nestjs/cqrs';
import { decodeStartingAfter } from '@nestjs-fastify-nx/core';
import { invalidCursorProblem } from '@nestjs-fastify-nx/contracts';
import { lastCursorOf } from '@nestjs-fastify-nx/shared';
import { TEAM_REPOSITORY } from '../../domain/ports/team-repository.port';
import type { TeamRepositoryPort } from '../../domain/ports/team-repository.port';
import { toTeamDto, type TeamDto } from '../dto/organization-role-application.dto';

@QueryHandler(ListTeamsQuery)
export class ListTeamsHandler implements IQueryHandler<ListTeamsQuery, ListTeamsResult> {
  constructor(@Inject(TEAM_REPOSITORY) private readonly teams: TeamRepositoryPort) {}

  async execute(query: ListTeamsQuery): Promise<ListTeamsResult> {
    const { items, hasMore } = await this.teams.findAllCursor({
      organizationId: query.organizationId,
      startingAfter: decodeStartingAfter(query.startingAfter, invalidCursorProblem()),
      limit: query.limit,
      search: query.search,
    });

    const data: TeamDto[] = items.map((team) => toTeamDto(team, team.memberCount));

    return { data, hasMore, lastCursor: lastCursorOf(items) };
  }
}
