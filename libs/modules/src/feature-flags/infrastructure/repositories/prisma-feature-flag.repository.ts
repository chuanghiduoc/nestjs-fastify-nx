import { Injectable } from '@nestjs/common';
import {
  holdTransactionLock,
  isUniqueViolation,
  PrismaService,
} from '@nestjs-fastify-nx/infra/database';
import { takePage } from '@nestjs-fastify-nx/shared';
import { FeatureFlag, MAX_FLAGS_PER_ORGANIZATION } from '../../domain/entities/feature-flag.entity';
import type {
  FeatureFlagRepositoryPort,
  FeatureFlagUpdateOutcome,
  FindFeatureFlagsCursorOptions,
  FindFeatureFlagsCursorResult,
} from '../../domain/ports/feature-flag-repository.port';
import {
  featureFlagKeyTaken,
  featureFlagLimitReached,
} from '../../application/feature-flag-errors';

@Injectable()
export class PrismaFeatureFlagRepository implements FeatureFlagRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(
    options: FindFeatureFlagsCursorOptions,
  ): Promise<FindFeatureFlagsCursorResult> {
    const { organizationId, startingAfter, limit } = options;

    const rows = await this.prisma.runTenantScoped(
      (client) =>
        client.orm.public.FeatureFlag.where({ organizationId })
          .orderBy([(row) => row.createdAt.desc(), (row) => row.id.desc()])
          .with(
            (query) =>
              startingAfter &&
              query
                .where((row) => row.createdAt.lte(startingAfter.createdAt))
                .cursor(startingAfter),
          )
          .limit(limit + 1)
          .all(),
      { readOnly: true },
    );

    const { items, hasMore } = takePage(rows, limit);
    return { items: items.map((row) => FeatureFlag.reconstitute(row)), hasMore };
  }

  async findAll(organizationId: string): Promise<FeatureFlag[]> {
    const rows = await this.prisma.runTenantScoped(
      (client) =>
        client.orm.public.FeatureFlag.where({ organizationId })
          .orderBy((row) => row.key.asc())
          .all(),
      { readOnly: false },
    );
    return rows.map((row) => FeatureFlag.reconstitute(row));
  }

  async findById(organizationId: string, id: string): Promise<FeatureFlag | null> {
    const row = await this.prisma.runTenantScoped(
      (client) => client.orm.public.FeatureFlag.where({ id, organizationId }).first(),
      { readOnly: false },
    );
    return row ? FeatureFlag.reconstitute(row) : null;
  }

  async create(flag: FeatureFlag): Promise<void> {
    try {
      await this.insertWithinLimit(flag);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw featureFlagKeyTaken();
      }
      throw err;
    }
  }

  private insertWithinLimit(flag: FeatureFlag): Promise<void> {
    const { organizationId } = flag;
    return this.prisma.runTenantScoped(
      async (client) => {
        await holdTransactionLock(client, `feature-flag-creation:${organizationId}`);
        const { defined } = await client.orm.public.FeatureFlag.where({ organizationId }).aggregate(
          (rows) => ({ defined: rows.count() }),
        );
        if (defined >= MAX_FLAGS_PER_ORGANIZATION) throw featureFlagLimitReached();
        await client.orm.public.FeatureFlag.create({
          id: flag.id,
          organizationId,
          key: flag.key,
          description: flag.description,
          enabled: flag.enabled,
          rolloutPercentage: flag.rolloutPercentage,
          createdAt: flag.createdAt,
          updatedAt: flag.updatedAt,
        });
      },
      { readOnly: false },
    );
  }

  update(flag: FeatureFlag): Promise<FeatureFlagUpdateOutcome> {
    return this.prisma.runTenantScoped(
      async (client): Promise<FeatureFlagUpdateOutcome> => {
        const count = await client.orm.public.FeatureFlag.where({
          id: flag.id,
          organizationId: flag.organizationId,
          version: flag.version,
        }).updateAndCount((row, { fns }) => ({
          description: flag.description,
          enabled: flag.enabled,
          rolloutPercentage: flag.rolloutPercentage,
          updatedAt: flag.updatedAt,
          version: fns.add(row.version, 1),
        }));
        if (count > 0) return 'updated';

        const current = await client.orm.public.FeatureFlag.where({
          id: flag.id,
          organizationId: flag.organizationId,
        })
          .select('id')
          .first();
        return current ? 'stale' : 'not_found';
      },
      { readOnly: false },
    );
  }

  async delete(organizationId: string, id: string): Promise<boolean> {
    const count = await this.prisma.runTenantScoped(
      (client) => client.orm.public.FeatureFlag.where({ id, organizationId }).deleteAndCount(),
      { readOnly: false },
    );
    return count > 0;
  }
}
