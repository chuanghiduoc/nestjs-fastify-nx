import { Injectable } from '@nestjs/common';
import { or } from '@prisma/orm-postgres/orm-client';
import { PrismaService, isForeignKeyViolation } from '@nestjs-fastify-nx/infra/database';
import { takePage, type Permission } from '@nestjs-fastify-nx/shared';
import { issuerLeftOrganization } from '../../application/api-key-errors';
import {
  ApiKey,
  LAST_USE_RESOLUTION_MS,
  type ApiKeyProps,
} from '../../domain/entities/api-key.entity';
import type {
  ApiKeyRepositoryPort,
  FindApiKeysCursorOptions,
  FindApiKeysCursorResult,
} from '../../domain/ports/api-key-repository.port';

type ApiKeyRow = Omit<ApiKeyProps, 'scopes'> & { scopes: readonly string[] };

const ISSUER_CONSTRAINTS: readonly string[] = [
  'api_keys_issuer_is_member',
  'api_keys_createdById_fkey',
  'api_keys_organizationId_fkey',
];

function toEntity(row: ApiKeyRow): ApiKey {
  return ApiKey.reconstitute({ ...row, scopes: row.scopes as Permission[] });
}

@Injectable()
export class PrismaApiKeyRepository implements ApiKeyRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(options: FindApiKeysCursorOptions): Promise<FindApiKeysCursorResult> {
    const { organizationId, startingAfter, limit, includeRevoked } = options;

    const rows = await this.prisma
      .writeTarget()
      .orm.public.ApiKey.where({ organizationId })
      .with((query) => !includeRevoked && query.where({ revokedAt: null }))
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

  async create(apiKey: ApiKey): Promise<void> {
    try {
      await this.prisma.writeTarget().orm.public.ApiKey.create({
        id: apiKey.id,
        organizationId: apiKey.organizationId,
        name: apiKey.name,
        prefix: apiKey.prefix,
        keyHash: apiKey.keyHash,
        scopes: [...apiKey.scopes],
        createdById: apiKey.createdById,
        expiresAt: apiKey.expiresAt,
        createdAt: apiKey.createdAt,
        updatedAt: apiKey.updatedAt,
      });
    } catch (err) {
      if (isForeignKeyViolation(err, ISSUER_CONSTRAINTS)) throw issuerLeftOrganization();
      throw err;
    }
  }

  async revoke(organizationId: string, id: string, revokedAt: Date): Promise<boolean> {
    const count = await this.prisma
      .writeTarget()
      .orm.public.ApiKey.where({ id, organizationId, revokedAt: null })
      .updateAndCount({ revokedAt });
    return count > 0;
  }

  async exists(organizationId: string, id: string): Promise<boolean> {
    const row = await this.prisma
      .writeTarget()
      .orm.public.ApiKey.where({ id, organizationId })
      .select('id')
      .first();
    return row !== null;
  }

  async findByHash(keyHash: string): Promise<ApiKey | null> {
    const row = await this.prisma.writeTarget().orm.public.ApiKey.where({ keyHash }).first();
    return row === null ? null : toEntity(row);
  }

  async recordUse(id: string, usedAt: Date): Promise<void> {
    const staleBefore = new Date(usedAt.getTime() - LAST_USE_RESOLUTION_MS);
    await this.prisma
      .writeTarget()
      .orm.public.ApiKey.where({ id })
      .where((row) => or(row.lastUsedAt.isNull(), row.lastUsedAt.lte(staleBefore)))
      .updateAndCount({ lastUsedAt: usedAt });
  }
}
