import { Inject } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  STORED_FILE_MAINTENANCE_REPOSITORY,
  type StoredFileMaintenanceRepositoryPort,
} from '../../domain/ports/stored-file-maintenance-repository.port';
import { StoredFileReclaimerService } from '../stored-file-reclaimer.service';
import { UPLOAD_RETENTION, type UploadRetention } from '../upload-retention';

export class ReclaimOrphanedUploadsCommand extends Command<void> {}

@CommandHandler(ReclaimOrphanedUploadsCommand)
export class ReclaimOrphanedUploadsHandler implements ICommandHandler<
  ReclaimOrphanedUploadsCommand,
  void
> {
  constructor(
    @Inject(STORED_FILE_MAINTENANCE_REPOSITORY)
    private readonly files: StoredFileMaintenanceRepositoryPort,
    private readonly reclaimer: StoredFileReclaimerService,
    @Inject(UPLOAD_RETENTION) private readonly retention: UploadRetention,
  ) {}

  async execute(): Promise<void> {
    const { orphanGraceMs, batchSize } = this.retention;
    const updatedBefore = new Date(Date.now() - orphanGraceMs);
    await this.reclaimer.reclaim({
      label: 'orphaned (owner deleted)',
      visibility: 'any',
      findFiles: () => this.files.findWithoutUser(updatedBefore, batchSize),
    });
    await this.reclaimer.reclaim({
      label: 'orphaned (organization deleted)',
      visibility: 'any',
      findFiles: () => this.files.findWithoutOrganization(updatedBefore, batchSize),
    });
  }
}
