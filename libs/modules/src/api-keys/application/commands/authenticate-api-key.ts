import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import type { Permission } from '@nestjs-fastify-nx/shared';
import { hashApiKey } from '../../domain/api-key-secret';
import {
  API_KEY_REPOSITORY,
  type ApiKeyRepositoryPort,
} from '../../domain/ports/api-key-repository.port';

export interface ApiKeyIdentity {
  readonly apiKeyId: string;
  readonly organizationId: string;
  readonly scopes: readonly Permission[];
}

export class AuthenticateApiKeyCommand extends Command<ApiKeyIdentity | null> {
  constructor(readonly presentedKey: string) {
    super();
  }
}

@CommandHandler(AuthenticateApiKeyCommand)
export class AuthenticateApiKeyHandler implements ICommandHandler<
  AuthenticateApiKeyCommand,
  ApiKeyIdentity | null
> {
  private readonly logger = new Logger(AuthenticateApiKeyHandler.name);

  constructor(@Inject(API_KEY_REPOSITORY) private readonly apiKeys: ApiKeyRepositoryPort) {}

  async execute({ presentedKey }: AuthenticateApiKeyCommand): Promise<ApiKeyIdentity | null> {
    const apiKey = await this.apiKeys.findByHash(hashApiKey(presentedKey));
    const now = new Date();
    if (!apiKey?.isUsableAt(now)) return null;

    if (apiKey.recordsUseAt(now)) this.recordUse(apiKey.id, now);
    return {
      apiKeyId: apiKey.id,
      organizationId: apiKey.organizationId,
      scopes: apiKey.scopes,
    };
  }

  // Fire-and-forget: last-used is telemetry, and awaiting it would put a write on the hot path of
  // every machine request. A failure must never fail the request it is describing.
  private recordUse(id: string, usedAt: Date): void {
    void this.apiKeys.recordUse(id, usedAt).catch((err: unknown) => {
      this.logger.warn({ err, apiKeyId: id }, 'Failed to record API key last-used timestamp');
    });
  }
}
