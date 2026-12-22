import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { STORAGE_PORT, type StoragePort } from '@nestjs-fastify-nx/infra/storage';
import {
  SCAN_START,
  STORED_FILE_MAINTENANCE_REPOSITORY,
  type DeletedFile,
  type StoredFileMaintenanceRepositoryPort,
} from '../../domain/ports/stored-file-maintenance-repository.port';
import { UPLOAD_RETENTION, type UploadRetention } from '../upload-retention';

export class PurgeDeletedUploadsCommand extends Command<number> {}

// Hard delete of rows a user soft-deleted. Storage first, row second: the reverse order would
// drop the only pointer to the object and leak it in the bucket forever. A retry is safe because
// an S3 delete of a missing key succeeds and removing a missing row matches zero rows.
@CommandHandler(PurgeDeletedUploadsCommand)
export class PurgeDeletedUploadsHandler implements ICommandHandler<
  PurgeDeletedUploadsCommand,
  number
> {
  private readonly logger = new Logger(PurgeDeletedUploadsHandler.name);
  private position = SCAN_START;

  constructor(
    @Inject(STORED_FILE_MAINTENANCE_REPOSITORY)
    private readonly files: StoredFileMaintenanceRepositoryPort,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(UPLOAD_RETENTION) private readonly retention: UploadRetention,
  ) {}

  async execute(): Promise<number> {
    const { batchSize, purgeMaxBatches, deletedRetainMs } = this.retention;
    const before = new Date(Date.now() - deletedRetainMs);
    let total = 0;

    for (let batch = 0; batch < purgeMaxBatches; batch++) {
      const page = await this.nextPage(before);
      if (page.length === 0) break;

      const purged = await this.purgePage(page);
      if (purged === 0) {
        this.logger.error(
          { candidates: page.length },
          'Stored-file retention purge made no progress; stopping this run',
        );
        break;
      }
      total += purged;
      if (page.length < batchSize) break;
    }

    if (total > 0) this.logger.log(`Purged ${total} soft-deleted stored file(s)`);
    return total;
  }

  private async nextPage(before: Date): Promise<DeletedFile[]> {
    const limit = this.retention.batchSize;
    const page = await this.files.findDeleted({ before, after: this.position, limit });
    const last = page.at(-1);
    this.position =
      last && page.length === limit ? { at: last.deletedAt, id: last.id } : SCAN_START;
    return page;
  }

  private async purgePage(page: readonly DeletedFile[]): Promise<number> {
    let purged = 0;
    for (const { id, key, bucket } of page) {
      try {
        await this.storage.delete(key, bucket);
        await this.files.remove(id);
        purged++;
      } catch (err) {
        this.logger.error({ err, fileId: id, key }, 'Stored-file retention purge failed');
      }
    }
    return purged;
  }
}
