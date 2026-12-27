import { Injectable } from '@nestjs/common';
import { isUniqueViolation, PrismaService } from '@nestjs-fastify-nx/infra/database';
import { takePage, type CursorPageSlice } from '@nestjs-fastify-nx/shared';
import { Term, type TermProps, type TermType } from './term.entity';
import type { TermAcceptanceRecord, TermPage, TermRepositoryPort } from './term-repository.port';
import { termVersionTaken } from './term-errors';

type TermRow = Omit<TermProps, 'type'> & { type: string };

function toEntity(row: TermRow): Term {
  return Term.reconstitute({ ...row, type: row.type as TermType });
}

@Injectable()
export class PrismaTermRepository implements TermRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findPublished({ startingAfter, limit }: TermPage): Promise<CursorPageSlice<Term>> {
    const rows = await this.prisma
      .readTarget()
      .orm.public.Term.where((row) => row.publishedAt.isNotNull())
      .orderBy([(row) => row.publishedAt.desc(), (row) => row.id.desc()])
      .with(
        (query) =>
          startingAfter &&
          query
            .where((row) => row.publishedAt.lte(startingAfter.createdAt))
            .cursor({ publishedAt: startingAfter.createdAt, id: startingAfter.id }),
      )
      .limit(limit + 1)
      .all();
    const { items, hasMore } = takePage(rows, limit);
    return { items: items.map(toEntity), hasMore };
  }

  async findDrafts({ startingAfter, limit }: TermPage): Promise<CursorPageSlice<Term>> {
    const rows = await this.prisma
      .writeTarget()
      .orm.public.Term.where({ publishedAt: null })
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

  async findLatestPublished(type: TermType): Promise<Term | null> {
    const row = await this.prisma
      .readTarget()
      .orm.public.Term.where({ type })
      .where((row) => row.publishedAt.isNotNull())
      .orderBy([(row) => row.publishedAt.desc(), (row) => row.id.desc()])
      .first();
    return row ? toEntity(row) : null;
  }

  async findById(id: string): Promise<Term | null> {
    const row = await this.prisma.writeTarget().orm.public.Term.where({ id }).first();
    return row ? toEntity(row) : null;
  }

  async create(term: Term): Promise<void> {
    try {
      await this.prisma.writeTarget().orm.public.Term.select('id').create({
        id: term.id,
        type: term.type,
        version: term.version,
        content: term.content,
        publishedAt: term.publishedAt,
        createdAt: term.createdAt,
        updatedAt: term.updatedAt,
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw termVersionTaken();
      }
      throw err;
    }
  }

  // Compare-and-set on the unpublished row so two concurrent publishes cannot move the date that
  // records when the document became binding.
  async publish(id: string, publishedAt: Date): Promise<boolean> {
    const count = await this.prisma
      .writeTarget()
      .orm.public.Term.where({ id, publishedAt: null })
      .updateAndCount({ publishedAt });
    return count > 0;
  }

  async recordAcceptance(input: {
    termId: string;
    userId: string;
    acceptedAt: Date;
    ipAddress: string | null;
  }): Promise<void> {
    await this.prisma
      .writeTarget()
      .orm.public.TermAcceptance.createAndCount([input], { onConflict: 'skip' });
  }

  async findAcceptances(userId: string): Promise<TermAcceptanceRecord[]> {
    const rows = await this.prisma
      .readTarget()
      .orm.public.TermAcceptance.where({ userId })
      .select('termId', 'acceptedAt')
      .include('term', (term) => term.select('type', 'version'))
      .orderBy((row) => row.acceptedAt.desc())
      .all();

    return rows.flatMap(({ term, termId, acceptedAt }) =>
      term ? [{ termId, type: term.type as TermType, version: term.version, acceptedAt }] : [],
    );
  }
}
