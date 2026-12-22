import { Inject } from '@nestjs/common';
import { Query, QueryHandler, type IQueryHandler } from '@nestjs/cqrs';
import { DomainException } from '@nestjs-fastify-nx/core';
import { invalidCursorProblem } from '@nestjs-fastify-nx/contracts';
import {
  decodeCursor,
  lastCursorOf,
  type DecodedCursor,
  type UserStatusValue,
} from '@nestjs-fastify-nx/shared';
import {
  MEMBER_REPOSITORY,
  type MemberRepositoryPort,
} from '../../domain/ports/member-repository.port';
import type { MemberListItemDto } from '../dto/member-list-item.dto';

export interface ListMembersResult {
  data: MemberListItemDto[];
  hasMore: boolean;
  lastCursor: string | null;
}

export interface ListMembersFilters {
  readonly startingAfter?: string;
  readonly role?: string;
  readonly status?: UserStatusValue;
  readonly search?: string;
}

export class ListMembersQuery extends Query<ListMembersResult> {
  readonly organizationId: string;
  readonly limit: number;
  readonly startingAfter?: string;
  readonly role?: string;
  readonly status?: UserStatusValue;
  readonly search?: string;

  constructor(organizationId: string, limit: number, filters: ListMembersFilters = {}) {
    super();
    this.organizationId = organizationId;
    this.limit = limit;
    this.startingAfter = filters.startingAfter;
    this.role = filters.role;
    this.status = filters.status;
    this.search = filters.search;
  }
}

@QueryHandler(ListMembersQuery)
export class ListMembersHandler implements IQueryHandler<ListMembersQuery, ListMembersResult> {
  constructor(@Inject(MEMBER_REPOSITORY) private readonly members: MemberRepositoryPort) {}

  async execute(query: ListMembersQuery): Promise<ListMembersResult> {
    const { items, hasMore } = await this.members.findAllCursor({
      organizationId: query.organizationId,
      startingAfter: this.decodeStartingAfter(query.startingAfter),
      limit: query.limit,
      role: query.role,
      status: query.status,
      search: query.search,
    });

    const data: MemberListItemDto[] = items.map((member) => ({
      id: member.id,
      email: member.email,
      name: member.name,
      role: member.role,
      status: member.status,
      createdAt: member.createdAt,
      updatedAt: member.updatedAt,
    }));

    return { data, hasMore, lastCursor: lastCursorOf(items) };
  }

  private decodeStartingAfter(raw?: string): DecodedCursor | undefined {
    if (!raw) return undefined;
    const decoded = decodeCursor(raw);
    if (!decoded) throw new DomainException(invalidCursorProblem());
    return decoded;
  }
}
