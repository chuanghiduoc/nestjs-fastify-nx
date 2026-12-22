import { Inject, Injectable, Logger } from '@nestjs/common';
import { STORAGE_PORT, type StoragePort } from '@nestjs-fastify-nx/core';
import {
  STORED_FILE_MAINTENANCE_REPOSITORY,
  type FileVisibility,
  type ReclaimableFile,
  type StoredFileMaintenanceRepositoryPort,
} from '../domain/ports/stored-file-maintenance-repository.port';
import { STORED_FILE_STATUS, type StoredFileStatus } from '../domain/stored-file-status';

export interface ReclaimScan {
  readonly label: string;
  readonly visibility: FileVisibility;
  readonly findFiles: () => Promise<ReclaimableFile[]>;
}

export interface ReclaimedPage {
  readonly scanned: number;
}

function isUnverified(status: StoredFileStatus): boolean {
  return status === STORED_FILE_STATUS.FINALIZING || status === STORED_FILE_STATUS.VERIFYING;
}

@Injectable()
export class StoredFileReclaimerService {
  private readonly logger = new Logger(StoredFileReclaimerService.name);

  constructor(
    @Inject(STORED_FILE_MAINTENANCE_REPOSITORY)
    private readonly files: StoredFileMaintenanceRepositoryPort,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {}

  async reclaim({ label, visibility, findFiles }: ReclaimScan): Promise<ReclaimedPage> {
    let candidates: ReclaimableFile[];
    try {
      candidates = await findFiles();
    } catch (err) {
      this.logger.error({ err, scan: label }, 'Stored-file cleanup scan failed');
      return { scanned: 0 };
    }

    let deleted = 0;
    for (const file of candidates) {
      try {
        if (await this.reclaimFile(file, visibility)) deleted++;
      } catch (err) {
        this.logger.error(
          { err, scan: label, fileId: file.id, key: file.key },
          'Stored-file cleanup failed',
        );
      }
    }

    if (deleted > 0) this.logger.log(`Deleted ${deleted} ${label} stored file(s)`);
    return { scanned: candidates.length };
  }

  private async reclaimFile(file: ReclaimableFile, visibility: FileVisibility): Promise<boolean> {
    if (isUnverified(file.status) && !(await this.confirmUnverifiedObject(file))) return false;
    if (!(await this.files.claim(file, visibility))) return false;

    await this.storage.delete(file.key, file.bucket);
    await this.files.remove(file.id);
    return true;
  }

  // Never recover VERIFYING directly to READY: doing so bypasses the malware scanner. A HEAD
  // failure still skips cleanup because deleting a possibly live object would be destructive.
  private async confirmUnverifiedObject(file: ReclaimableFile): Promise<boolean> {
    try {
      const meta = await this.storage.head(file.key, file.bucket);
      if (meta && file.status === STORED_FILE_STATUS.VERIFYING) {
        this.logger.error(
          { fileId: file.id, key: file.key, updatedAt: file.updatedAt },
          'Stored file still waits for its malware scan; check the scanner and the verification queue',
        );
        return false;
      }
      if (meta) {
        this.logger.warn(
          { status: file.status, fileId: file.id, key: file.key },
          'Deleting stale unverified object',
        );
      }
      return true;
    } catch (err) {
      this.logger.warn(
        { err, status: file.status, fileId: file.id, key: file.key },
        'Skipping stored-file cleanup because HEAD failed',
      );
      return false;
    }
  }
}
