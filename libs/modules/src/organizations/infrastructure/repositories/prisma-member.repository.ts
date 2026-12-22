import { Injectable } from '@nestjs/common';
import { Prisma, PrismaService, escapeLikePattern } from '@nestjs-fastify-nx/infra/database';
import { keysetAfter, takePage, type UserStatusValue } from '@nestjs-fastify-nx/shared';
import type {
  FindMembersCursorOptions,
  FindMembersCursorResult,
  MemberRecord,
  MemberRepositoryPort,
} from '../../domain/ports/member-repository.port';

const MEMBER_SELECT = {
  id: true,
  role: true,
  createdAt: true,
  user: {
    select: { id: true, email: true, name: true, status: true, createdAt: true, updatedAt: true },
  },
} satisfies Prisma.MemberSelect;

type MemberRow = Prisma.MemberGetPayload<{ select: typeof MEMBER_SELECT }>;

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

function accountFilter({ status, search }: FindMembersCursorOptions): Prisma.MemberWhereInput {
  if (!status && !search) return {};
  return { user: { ...(status ? { status } : {}), ...(search ? matchesSearch(search) : {}) } };
}

function memberFilter(options: FindMembersCursorOptions): Prisma.MemberWhereInput {
  const { organizationId, role, startingAfter } = options;
  return {
    organizationId,
    ...accountFilter(options),
    ...(role ? holdsRole(role) : {}),
    ...(startingAfter ? { AND: [keysetAfter(startingAfter)] } : {}),
  };
}

function toMember({ id, createdAt, role, user }: MemberRow): MemberRecord {
  return {
    ...user,
    role,
    status: user.status as UserStatusValue,
    membership: { id, createdAt },
  };
}

@Injectable()
export class PrismaMemberRepository implements MemberRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(options: FindMembersCursorOptions): Promise<FindMembersCursorResult> {
    const { limit } = options;
    const rows = await this.prisma.readTarget().member.findMany({
      where: memberFilter(options),
      select: MEMBER_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const { items, hasMore } = takePage(rows, limit);
    return { items: items.map(toMember), hasMore };
  }
}
