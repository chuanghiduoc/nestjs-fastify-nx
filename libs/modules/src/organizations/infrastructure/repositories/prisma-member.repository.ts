import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  containsPattern,
  escapeLikePattern,
  type ModelFields,
  type RowCondition,
} from '@nestjs-fastify-nx/infra/database';
import { takePage, type UserStatusValue } from '@nestjs-fastify-nx/shared';
import { or } from '@prisma/orm-postgres/orm-client';
import type {
  FindMembersCursorOptions,
  FindMembersCursorResult,
  MemberRepositoryPort,
} from '../../domain/ports/member-repository.port';

function holdsRole(role: string): (row: ModelFields<'Member'>) => RowCondition {
  const escaped = escapeLikePattern(role);
  return (row) =>
    or(
      row.role.eq(role),
      row.role.like(`${escaped},%`),
      row.role.like(`%,${escaped}`),
      row.role.like(`%,${escaped},%`),
    );
}

function matchesSearch(search: string): (row: ModelFields<'User'>) => RowCondition {
  const pattern = containsPattern(search);
  return (row) => or(row.email.ilike(pattern), row.name.ilike(pattern));
}

@Injectable()
export class PrismaMemberRepository implements MemberRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(options: FindMembersCursorOptions): Promise<FindMembersCursorResult> {
    const { organizationId, role, status, search, startingAfter, limit } = options;
    const rows = await this.prisma
      .readTarget()
      .orm.public.Member.where({ organizationId })
      .select('id', 'role', 'createdAt')
      .include('user')
      .with((query) => role && query.where(holdsRole(role)))
      .with((query) => status && query.where((row) => row.user.some({ status })))
      .with((query) => search && query.where((row) => row.user.some(matchesSearch(search))))
      .orderBy([(row) => row.createdAt.desc(), (row) => row.id.desc()])
      .with(
        (query) =>
          startingAfter &&
          query.where((row) => row.createdAt.lte(startingAfter.createdAt)).cursor(startingAfter),
      )
      .limit(limit + 1)
      .all();
    const { items, hasMore } = takePage(rows, limit);
    return {
      items: items.map(({ id, createdAt, role: heldRole, user }) => ({
        id: user.id,
        email: user.email,
        name: user.name,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        role: heldRole,
        status: user.status as UserStatusValue,
        membership: { id, createdAt },
      })),
      hasMore,
    };
  }
}
