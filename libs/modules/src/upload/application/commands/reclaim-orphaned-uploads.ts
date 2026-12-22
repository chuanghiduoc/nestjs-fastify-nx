import { Inject } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  SCAN_START,
  STORED_FILE_MAINTENANCE_REPOSITORY,
  type FileScan,
  type ReclaimableFile,
  type ScanPosition,
  type StoredFileMaintenanceRepositoryPort,
} from '../../domain/ports/stored-file-maintenance-repository.port';
import { positionAfter } from '../scan-position';
import { StoredFileReclaimerService } from '../stored-file-reclaimer.service';
import { UPLOAD_RETENTION, type UploadRetention } from '../upload-retention';

interface OrphanRule {
  readonly label: string;
  readonly findPage: (scan: FileScan) => Promise<ReclaimableFile[]>;
}

export class ReclaimOrphanedUploadsCommand extends Command<void> {}

@CommandHandler(ReclaimOrphanedUploadsCommand)
export class ReclaimOrphanedUploadsHandler implements ICommandHandler<
  ReclaimOrphanedUploadsCommand,
  void
> {
  private readonly positions = new Map<OrphanRule, ScanPosition>();
  private readonly rules: readonly OrphanRule[];

  constructor(
    @Inject(STORED_FILE_MAINTENANCE_REPOSITORY) files: StoredFileMaintenanceRepositoryPort,
    private readonly reclaimer: StoredFileReclaimerService,
    @Inject(UPLOAD_RETENTION) private readonly retention: UploadRetention,
  ) {
    this.rules = [
      {
        label: 'orphaned (owner deleted)',
        findPage: (scan) => files.findWithoutUser(scan),
      },
      {
        label: 'orphaned (organization deleted)',
        findPage: (scan) => files.findWithoutOrganization(scan),
      },
    ];
  }

  async execute(): Promise<void> {
    const before = new Date(Date.now() - this.retention.orphanGraceMs);
    for (const rule of this.rules) await this.sweep(rule, before);
  }

  private async sweep(rule: OrphanRule, before: Date): Promise<void> {
    const { batchSize, purgeMaxBatches } = this.retention;
    for (let batch = 0; batch < purgeMaxBatches; batch++) {
      const { scanned } = await this.reclaimer.reclaim({
        label: rule.label,
        visibility: 'any',
        findFiles: () => this.nextPage(rule, before),
      });
      if (scanned < batchSize) return;
    }
  }

  private async nextPage(rule: OrphanRule, before: Date): Promise<ReclaimableFile[]> {
    const limit = this.retention.batchSize;
    const after = this.positions.get(rule) ?? SCAN_START;
    const page = await rule.findPage({ before, after, limit });
    this.positions.set(rule, positionAfter(page, limit));
    return page;
  }
}
