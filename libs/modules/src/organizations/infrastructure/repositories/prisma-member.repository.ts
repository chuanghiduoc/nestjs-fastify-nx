import { Injectable } from '@nestjs/common';
import { Prisma, PrismaService, escapeLikePattern } from '@nestjs-fastify-nx/infra/database';
import { keysetAfter, takePage, type UserStatusValue } from '@nestjs-fastify-nx/shared';
import type {
  FindMembersCursorOptions,
  FindMembersCursorResult,
  MemberRecord,
  MemberRepositoryPort,
} from '../../domain/ports/member-repository.port';

type MemberRow = {
  id: string;
  email: string;
  name: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  memberships: { role: string }[];
};

function holdsRole(role: string): Prisma.MemberWhereInput {
  const escaped = escapeLikePattern(role);
  return {
    OR: [
      { role },
      { role: { startsWith: `${escaped},` } },
      { role: { endsWith: `,${escaped}` } },
      { role: { contains: `,${escaped},` } },
    ],
  };
}

function matchesSearch(search: string): Prisma.UserWhereInput {
  const contains = escapeLikePattern(search);
  return {
    OR: [{ email: { contains, mode: 'insensitive' } }, { name: { contains, mode: 'insensitive' } }],
  };
}

function memberFilter(options: FindMembersCursorOptions): Prisma.UserWhereInput {
  const { organizationId, role, status, search, startingAfter } = options;
  return {
    memberships: { some: { organizationId, ...(role ? holdsRole(role) : {}) } },
    ...(status ? { status } : {}),
    ...(search ? matchesSearch(search) : {}),
    ...(startingAfter ? { AND: [keysetAfter(startingAfter)] } : {}),
  };
}

function toMember({ memberships, status, ...account }: MemberRow): MemberRecord {
  return {
    ...account,
    role: memberships[0]?.role ?? '',
    status: status as UserStatusValue,
  };
}

@Injectable()
export class PrismaMemberRepository implements MemberRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(options: FindMembersCursorOptions): Promise<FindMembersCursorResult> {
    const { organizationId, limit } = options;
    const rows = await this.prisma.readTarget().user.findMany({
      where: memberFilter(options),
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        memberships: { where: { organizationId }, select: { role: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const { items, hasMore } = takePage(rows, limit);
    return { items: items.map(toMember), hasMore };
  }
}
