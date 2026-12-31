import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  containsPattern,
  isUniqueViolation,
  type TransactionClient,
} from '@nestjs-fastify-nx/infra/database';
import { takePage } from '@nestjs-fastify-nx/shared';
import { Team, type TeamProps } from '../../domain/entities/team.entity';
import type {
  FindTeamsCursorOptions,
  FindTeamsCursorResult,
  TeamRepositoryPort,
  TeamUpdateOutcome,
  TeamWithMemberCount,
} from '../../domain/ports/team-repository.port';
import { teamNameTaken } from '../../application/organization-errors';

function toEntity({ members, ...team }: TeamProps & { members: number }): TeamWithMemberCount {
  return Object.assign(Team.reconstitute(team), { memberCount: members });
}

@Injectable()
export class PrismaTeamRepository implements TeamRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(options: FindTeamsCursorOptions): Promise<FindTeamsCursorResult> {
    const { organizationId, startingAfter, limit, search } = options;

    const rows = await this.prisma
      .readTarget()
      .orm.public.Team.where({ organizationId })
      .include('members', (members) => members.count())
      .with((query) => search && query.where((row) => row.name.ilike(containsPattern(search))))
      .orderBy([(row) => row.createdAt.desc(), (row) => row.id.desc()])
      .with(
        (query) =>
          startingAfter &&
          query.where((row) => row.createdAt.lte(startingAfter.createdAt)).cursor(startingAfter),
      )
      .limit(limit + 1)
      .all();

    const { items, hasMore } = takePage(rows, limit);
    return { items: items.map(toEntity), hasMore };
  }

  async findById(organizationId: string, id: string): Promise<TeamWithMemberCount | null> {
    const row = await this.prisma
      .writeTarget()
      .orm.public.Team.where({ id, organizationId })
      .include('members', (members) => members.count())
      .first();
    return row ? toEntity(row) : null;
  }

  async create(team: Team): Promise<void> {
    try {
      await this.prisma.transaction((client) =>
        client.orm.public.Team.create({
          id: team.id,
          organizationId: team.organizationId,
          name: team.name,
          createdAt: team.createdAt,
        }),
      );
    } catch (err) {
      throw this.translate(err);
    }
  }

  async update(team: Team): Promise<TeamUpdateOutcome> {
    try {
      return await this.prisma.transaction((client) => this.updateVersion(client, team));
    } catch (err) {
      throw this.translate(err);
    }
  }

  async delete(organizationId: string, id: string): Promise<boolean> {
    const count = await this.prisma.transaction((client) =>
      client.orm.public.Team.where({ id, organizationId }).deleteAndCount(),
    );
    return count > 0;
  }

  private async updateVersion(client: TransactionClient, team: Team): Promise<TeamUpdateOutcome> {
    const count = await client.orm.public.Team.where({
      id: team.id,
      organizationId: team.organizationId,
      version: team.version,
    }).updateAndCount({ name: team.name });
    if (count > 0) return 'updated';

    const current = await client.orm.public.Team.where({
      id: team.id,
      organizationId: team.organizationId,
    })
      .select('id')
      .first();
    return current ? 'stale' : 'not_found';
  }

  private translate(err: unknown): unknown {
    if (isUniqueViolation(err)) {
      return teamNameTaken();
    }
    return err;
  }
}
