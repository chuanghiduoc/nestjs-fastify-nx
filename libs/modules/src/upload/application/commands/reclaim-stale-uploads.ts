import { Inject } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  SCAN_START,
  STORED_FILE_MAINTENANCE_REPOSITORY,
  type FileVisibility,
  type ReclaimableFile,
  type ScanPosition,
  type StoredFileMaintenanceRepositoryPort,
} from '../../domain/ports/stored-file-maintenance-repository.port';
import { StoredFileReclaimerService } from '../stored-file-reclaimer.service';
import { UPLOAD_RETENTION, type UploadRetention } from '../upload-retention';
import { STORED_FILE_STATUS, type StoredFileStatus } from '../../domain/stored-file-status';

interface StaleRule {
  readonly label: string;
  readonly status: StoredFileStatus;
  readonly visibility: FileVisibility;
  readonly staleAfterMs: number;
}

export class ReclaimStaleUploadsCommand extends Command<void> {}

// Three separate index-friendly scans instead of one query OR-ing all conditions together: a
// top-level OR defeats the (status, updatedAt) index because Postgres can't range-scan on a
// condition that spans rows with different statuses in one pass, forcing a sequential scan of
// the whole table every hour. Each query below is a single equality-then-range lookup that the
// (status, updatedAt) index serves directly. Each scan is independently guarded so one failing
// query doesn't skip the others on the same cron tick.
@CommandHandler(ReclaimStaleUploadsCommand)
export class ReclaimStaleUploadsHandler implements ICommandHandler<
  ReclaimStaleUploadsCommand,
  void
> {
  private readonly positions = new Map<StoredFileStatus, ScanPosition>();
  private readonly rules: readonly StaleRule[];

  constructor(
    @Inject(STORED_FILE_MAINTENANCE_REPOSITORY)
    private readonly files: StoredFileMaintenanceRepositoryPort,
    private readonly reclaimer: StoredFileReclaimerService,
    @Inject(UPLOAD_RETENTION) private readonly retention: UploadRetention,
  ) {
    this.rules = [
      {
        label: 'REJECTED (retained)',
        status: STORED_FILE_STATUS.REJECTED,
        visibility: 'any',
        staleAfterMs: retention.rejectedRetainMs,
      },
      {
        label: 'FINALIZING (stale)',
        status: STORED_FILE_STATUS.FINALIZING,
        visibility: 'live',
        staleAfterMs: retention.finalizingStaleMs,
      },
      {
        label: 'VERIFYING (stale)',
        status: STORED_FILE_STATUS.VERIFYING,
        visibility: 'live',
        staleAfterMs: retention.verifyingStaleMs,
      },
    ];
  }

  async execute(): Promise<void> {
    for (const rule of this.rules) {
      await this.reclaimer.reclaim({
        label: rule.label,
        visibility: rule.visibility,
        findFiles: () => this.nextPage(rule),
      });
    }
  }

  private async nextPage(rule: StaleRule): Promise<ReclaimableFile[]> {
    const { status, visibility, staleAfterMs } = rule;
    const limit = this.retention.batchSize;
    const page = await this.files.findStale({
      status,
      visibility,
      before: new Date(Date.now() - staleAfterMs),
      after: this.positions.get(status) ?? SCAN_START,
      limit,
    });
    const last = page.at(-1);
    if (last && page.length === limit) {
      this.positions.set(status, { at: last.updatedAt, id: last.id });
    } else {
      this.positions.delete(status);
    }
    return page;
  }
}
