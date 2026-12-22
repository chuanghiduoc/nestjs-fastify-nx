import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { OBJECT_EXPIRY_PORT, type ObjectExpiryPort } from '@nestjs-fastify-nx/core';
import { STAGING_PREFIX } from '../../domain/entities/stored-file.entity';
import { UPLOAD_RETENTION, type UploadRetention } from '../upload-retention';

export class ExpireStagedUploadsCommand extends Command<void> {}

@CommandHandler(ExpireStagedUploadsCommand)
export class ExpireStagedUploadsHandler implements ICommandHandler<
  ExpireStagedUploadsCommand,
  void
> {
  private readonly logger = new Logger(ExpireStagedUploadsHandler.name);

  constructor(
    @Inject(OBJECT_EXPIRY_PORT) private readonly objects: ObjectExpiryPort,
    @Inject(UPLOAD_RETENTION) private readonly retention: UploadRetention,
  ) {}

  async execute(): Promise<void> {
    const cutoff = new Date(Date.now() - this.retention.stagedRetainMs);
    const count = await this.objects.deleteObjectsOlderThan(STAGING_PREFIX, cutoff);
    if (count > 0) this.logger.log({ count }, 'Expired unconfirmed staging objects');
  }
}
