import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { Prisma } from '@nestjs-fastify-nx/infra/database';
import {
  keysetAfter,
  takePage,
  type CursorPageSlice,
  type DecodedCursor,
} from '@nestjs-fastify-nx/shared';
import { Term, type TermType } from './term.entity';
import type { TermAcceptanceRecord, TermPage, TermRepositoryPort } from './term-repository.port';
import { termVersionTaken } from './term-errors';

type TermRow = {
  id: string;
  type: string;
  version: string;
  content: string;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function toEntity(row: TermRow): Term {
  return Term.reconstitute({ ...row, type: row.type as TermType });
}

function publishedBefore({ createdAt: publishedAt, id }: DecodedCursor): Prisma.TermWhereInput {
  return {
    publishedAt: { lte: publishedAt },
    OR: [{ publishedAt: { lt: publishedAt } }, { publishedAt, id: { lt: id } }],
  };
}

@Injectable()
export class PrismaTermRepository implements TermRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findPublished({ startingAfter, limit }: TermPage): Promise<CursorPageSlice<Term>> {
    const rows = await this.prisma.readTarget().term.findMany({
      where: startingAfter ? publishedBefore(startingAfter) : { publishedAt: { not: null } },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const { items, hasMore } = takePage(rows, limit);
    return { items: items.map(toEntity), hasMore };
  }

  async findDrafts({ startingAfter, limit }: TermPage): Promise<CursorPageSlice<Term>> {
    const rows = await this.prisma.writeTarget().term.findMany({
      where: { publishedAt: null, ...(startingAfter && keysetAfter(startingAfter)) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const { items, hasMore } = takePage(rows, limit);
    return { items: items.map(toEntity), hasMore };
  }

  async findLatestPublished(type: TermType): Promise<Term | null> {
    const row = await this.prisma.readTarget().term.findFirst({
      where: { type, publishedAt: { not: null } },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
    });
    return row ? toEntity(row) : null;
  }

  async findById(id: string): Promise<Term | null> {
    const row = await this.prisma.writeTarget().term.findUnique({ where: { id } });
    return row ? toEntity(row) : null;
  }

  async create(term: Term): Promise<void> {
    try {
      await this.prisma.writeTarget().term.create({
        data: {
          id: term.id,
          type: term.type,
          version: term.version,
          content: term.content,
          publishedAt: term.publishedAt,
          createdAt: term.createdAt,
          updatedAt: term.updatedAt,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw termVersionTaken();
      }
      throw err;
    }
  }

  // Compare-and-set on the unpublished row so two concurrent publishes cannot move the date that
  // records when the document became binding.
  async publish(id: string, publishedAt: Date): Promise<boolean> {
    const { count } = await this.prisma
      .writeTarget()
      .term.updateMany({ where: { id, publishedAt: null }, data: { publishedAt } });
    return count > 0;
  }

  async recordAcceptance(input: {
    termId: string;
    userId: string;
    acceptedAt: Date;
    ipAddress: string | null;
  }): Promise<void> {
    await this.prisma.writeTarget().termAcceptance.createMany({
      data: {
        termId: input.termId,
        userId: input.userId,
        acceptedAt: input.acceptedAt,
        ipAddress: input.ipAddress,
      },
      // Acceptance is a point in time that already happened; re-submitting must not move it.
      skipDuplicates: true,
    });
  }

  async findAcceptances(userId: string): Promise<TermAcceptanceRecord[]> {
    const rows = await this.prisma.readTarget().termAcceptance.findMany({
      where: { userId },
      include: { term: { select: { type: true, version: true } } },
      orderBy: { acceptedAt: 'desc' },
    });

    return rows.map((row) => ({
      termId: row.termId,
      type: row.term.type as TermType,
      version: row.term.version,
      acceptedAt: row.acceptedAt,
    }));
  }
}
