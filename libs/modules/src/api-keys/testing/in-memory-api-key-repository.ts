import { paginateNewestFirst } from '@nestjs-fastify-nx/shared';
import { ApiKey } from '../domain/entities/api-key.entity';
import type {
  ApiKeyRepositoryPort,
  FindApiKeysCursorOptions,
  FindApiKeysCursorResult,
} from '../domain/ports/api-key-repository.port';

export class InMemoryApiKeyRepository implements ApiKeyRepositoryPort {
  private readonly keys = new Map<string, ApiKey>();
  private readonly revoked = new Map<string, Date>();
  private readonly used = new Map<string, Date>();

  seed(apiKey: ApiKey): void {
    this.keys.set(apiKey.id, apiKey);
  }

  findAllCursor(options: FindApiKeysCursorOptions): Promise<FindApiKeysCursorResult> {
    const matching = [...this.keys.values()]
      .filter((key) => key.organizationId === options.organizationId)
      .filter((key) => options.includeRevoked || !this.revoked.has(key.id));

    return Promise.resolve(
      paginateNewestFirst(matching, {
        startingAfter: options.startingAfter,
        limit: options.limit,
      }),
    );
  }

  create(apiKey: ApiKey): Promise<void> {
    this.seed(apiKey);
    return Promise.resolve();
  }

  revoke(organizationId: string, id: string): Promise<boolean> {
    const key = this.keys.get(id);
    if (!key || key.organizationId !== organizationId || this.revoked.has(id)) {
      return Promise.resolve(false);
    }
    this.revoked.set(id, new Date());
    return Promise.resolve(true);
  }

  exists(organizationId: string, id: string): Promise<boolean> {
    const key = this.keys.get(id);
    return Promise.resolve(key !== undefined && key.organizationId === organizationId);
  }

  findByHash(keyHash: string): Promise<ApiKey | null> {
    const key = [...this.keys.values()].find((candidate) => candidate.keyHash === keyHash);
    if (!key) return Promise.resolve(null);
    return Promise.resolve(
      ApiKey.reconstitute({
        id: key.id,
        organizationId: key.organizationId,
        name: key.name,
        prefix: key.prefix,
        keyHash: key.keyHash,
        scopes: key.scopes,
        createdById: key.createdById,
        lastUsedAt: this.used.get(key.id) ?? key.lastUsedAt,
        expiresAt: key.expiresAt,
        revokedAt: this.revoked.get(key.id) ?? key.revokedAt,
        createdAt: key.createdAt,
        updatedAt: key.updatedAt,
      }),
    );
  }

  recordUse(id: string, usedAt: Date): Promise<void> {
    this.used.set(id, usedAt);
    return Promise.resolve();
  }

  lastUseOf(id: string): Date | undefined {
    return this.used.get(id);
  }

  isRevoked(id: string): boolean {
    return this.revoked.has(id);
  }
}
