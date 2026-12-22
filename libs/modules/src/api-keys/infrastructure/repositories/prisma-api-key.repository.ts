import { Injectable } from '@nestjs/common';
import { PrismaService, isForeignKeyViolation } from '@nestjs-fastify-nx/infra/database';
import { Prisma } from '@nestjs-fastify-nx/infra/database';
import { keysetAfter, takePage, type Permission } from '@nestjs-fastify-nx/shared';
import { issuerLeftOrganization } from '../../application/api-key-errors';
import { ApiKey } from '../../domain/entities/api-key.entity';
import type {
  ApiKeyRepositoryPort,
  FindApiKeysCursorOptions,
  FindApiKeysCursorResult,
} from '../../domain/ports/api-key-repository.port';

type ApiKeyRow = {
  id: string;
  organizationId: string;
  name: string;
  prefix: string;
  keyHash: string;
  scopes: string[];
  createdById: string | null;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const ISSUER_CONSTRAINTS: readonly string[] = [
  'api_keys_issuer_is_member',
  'api_keys_createdById_fkey',
  'api_keys_organizationId_fkey',
];

function toEntity(row: ApiKeyRow): ApiKey {
  return ApiKey.reconstitute({ ...row, scopes: row.scopes as Permission[] });
}

const LAST_USE_RESOLUTION_MS = 60_000;

@Injectable()
export class PrismaApiKeyRepository implements ApiKeyRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(options: FindApiKeysCursorOptions): Promise<FindApiKeysCursorResult> {
    const { organizationId, startingAfter, limit, includeRevoked } = options;

    const where: Prisma.ApiKeyWhereInput = { organizationId };
    if (!includeRevoked) where.revokedAt = null;
    if (startingAfter) where.AND = [keysetAfter(startingAfter)];

    const rows = await this.prisma.writeTarget().apiKey.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const { items, hasMore } = takePage(rows, limit);
    return { items: items.map(toEntity), hasMore };
  }

  async create(apiKey: ApiKey): Promise<void> {
    try {
      await this.prisma.writeTarget().apiKey.create({
        data: {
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
        },
      });
    } catch (err) {
      if (isForeignKeyViolation(err, ISSUER_CONSTRAINTS)) throw issuerLeftOrganization();
      throw err;
    }
  }

  async revoke(organizationId: string, id: string, revokedAt: Date): Promise<boolean> {
    const { count } = await this.prisma.writeTarget().apiKey.updateMany({
      where: { id, organizationId, revokedAt: null },
      data: { revokedAt },
    });
    return count > 0;
  }

  async exists(organizationId: string, id: string): Promise<boolean> {
    const row = await this.prisma
      .writeTarget()
      .apiKey.findFirst({ where: { id, organizationId }, select: { id: true } });
    return row !== null;
  }

  async findByHash(keyHash: string): Promise<ApiKey | null> {
    const row = await this.prisma.writeTarget().apiKey.findUnique({ where: { keyHash } });
    return row === null ? null : toEntity(row);
  }

  async recordUse(id: string, usedAt: Date): Promise<void> {
    const staleBefore = new Date(usedAt.getTime() - LAST_USE_RESOLUTION_MS);
    await this.prisma.writeTarget().apiKey.updateMany({
      where: { id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lte: staleBefore } }] },
      data: { lastUsedAt: usedAt },
    });
  }
}
