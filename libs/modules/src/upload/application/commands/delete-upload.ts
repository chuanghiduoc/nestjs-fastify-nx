import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  AUTHORIZATION_PORT,
  EVENT_PUBLISHER_PORT,
  type AuthorizationPort,
  type EventPublisherPort,
  TRANSACTION_PORT,
  type TransactionPort,
} from '@nestjs-fastify-nx/core';
import { DOMAIN_EVENTS, PERMISSIONS, RESOURCE_TYPES, generateId } from '@nestjs-fastify-nx/shared';
import type { FileDeletedPayload } from '../../contract';
import { objectNotFound, type StoredFile } from '../../domain/entities/stored-file.entity';
import {
  STORED_FILE_REPOSITORY,
  type StoredFileRepositoryPort,
} from '../../domain/ports/stored-file-repository.port';

export class DeleteUploadCommand extends Command<void> {
  constructor(
    readonly organizationId: string,
    readonly userId: string,
    readonly fileId: string,
  ) {
    super();
  }
}

@CommandHandler(DeleteUploadCommand)
export class DeleteUploadHandler implements ICommandHandler<DeleteUploadCommand, void> {
  private readonly logger = new Logger(DeleteUploadHandler.name);

  constructor(
    @Inject(STORED_FILE_REPOSITORY) private readonly files: StoredFileRepositoryPort,
    @Inject(AUTHORIZATION_PORT) private readonly authorization: AuthorizationPort,
    @Inject(TRANSACTION_PORT) private readonly database: TransactionPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute(command: DeleteUploadCommand): Promise<void> {
    const file = await this.files.findById(command.fileId);
    if (!file) throw objectNotFound();

    // Decided here rather than by the route guard: the owner-scoped grant needs the resource, and
    // only this layer has loaded it. A denial answers 404, not 403 — a caller must not learn that
    // a file they cannot touch exists.
    const decision = await this.authorization.check(
      {
        type: 'user',
        userId: command.userId,
        organizationId: command.organizationId,
      },
      PERMISSIONS.FILE_DELETE,
      {
        type: RESOURCE_TYPES.FILE,
        id: file.id,
        organizationId: file.organizationId,
        ownerId: file.userId,
      },
    );
    if (!decision.allowed) throw objectNotFound();

    const deleted = await this.softDeleteWithEvent(file, command.userId);
    if (!deleted) return;

    this.logger.log(
      { fileId: file.id, key: file.key, organizationId: file.organizationId },
      'Stored file soft-deleted',
    );
  }

  private softDeleteWithEvent(file: StoredFile, userId: string): Promise<boolean> {
    const payload: FileDeletedPayload = { userId, ownerId: file.userId, key: file.key };

    return this.database.transaction(async () => {
      const deleted = await this.files.softDelete(file.id);
      if (!deleted) return false;

      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.FILES_DELETED,
        aggregateId: file.id,
        occurredAt: new Date(),
        organizationId: file.organizationId,
        payload,
      });
      return true;
    });
  }
}
