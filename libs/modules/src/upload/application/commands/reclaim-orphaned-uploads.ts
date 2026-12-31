import { Inject } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  SCAN_START,
  STORED_FILE_MAINTENANCE_REPOSITORY,
  type ReclaimableFile,
  type ScanPosition,
  type StoredFileMaintenanceRepositoryPort,
} from '../../domain/ports/stored-file-maintenance-repository.port';
import { positionAfter } from '../scan-position';
import { StoredFileReclaimerService } from '../stored-file-reclaimer.service';
import { UPLOAD_RETENTION, type UploadRetention } from '../upload-retention';

export class ReclaimOrphanedUploadsCommand extends Command<void> {}

@CommandHandler(ReclaimOrphanedUploadsCommand)
export class ReclaimOrphanedUploadsHandler implements ICommandHandler<
  ReclaimOrphanedUploadsCommand,
  void
> {
  private position: ScanPosition = SCAN_START;

  constructor(
    @Inject(STORED_FILE_MAINTENANCE_REPOSITORY)
    private readonly files: StoredFileMaintenanceRepositoryPort,
    private readonly reclaimer: StoredFileReclaimerService,
    @Inject(UPLOAD_RETENTION) private readonly retention: UploadRetention,
  ) {}

  async execute(): Promise<void> {
    const before = new Date(Date.now() - this.retention.orphanGraceMs);
    const { batchSize, purgeMaxBatches } = this.retention;
    for (let batch = 0; batch < purgeMaxBatches; batch++) {
      const { scanned } = await this.reclaimer.reclaim({
        label: 'orphaned (organization deleted)',
        visibility: 'any',
        findFiles: () => this.nextPage(before),
      });
      if (scanned < batchSize) return;
    }
  }

  private async nextPage(before: Date): Promise<ReclaimableFile[]> {
    const limit = this.retention.batchSize;
    const page = await this.files.findWithoutOrganization({ before, after: this.position, limit });
    this.position = positionAfter(page, limit);
    return page;
  }
}
