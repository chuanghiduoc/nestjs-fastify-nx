import type { StoredFileStatus } from '@nestjs-fastify-nx/shared';

export const STORED_FILE_MAINTENANCE_REPOSITORY = Symbol('STORED_FILE_MAINTENANCE_REPOSITORY');

export interface ScanPosition {
  readonly at: Date;
  readonly id: string;
}

export const SCAN_START: ScanPosition = {
  at: new Date(0),
  id: '00000000-0000-0000-0000-000000000000',
};

export interface FileScan {
  readonly before: Date;
  readonly after: ScanPosition;
  readonly limit: number;
}

export type FileVisibility = 'any' | 'live';

export interface StaleFileScan extends FileScan {
  readonly status: StoredFileStatus;
  readonly visibility: FileVisibility;
}

export interface ReclaimableFile {
  readonly id: string;
  readonly key: string;
  readonly bucket: string;
  readonly status: StoredFileStatus;
  readonly updatedAt: Date;
}

export interface DeletedFile {
  readonly id: string;
  readonly key: string;
  readonly bucket: string;
  readonly deletedAt: Date;
}

export interface UnverifiedFile {
  readonly id: string;
  readonly organizationId: string;
  readonly key: string;
  readonly bucket: string;
  readonly contentType: string;
  readonly updatedAt: Date;
}

export interface StoredFileMaintenanceRepositoryPort {
  findStale(scan: StaleFileScan): Promise<ReclaimableFile[]>;
  findWithoutUser(updatedBefore: Date, limit: number): Promise<ReclaimableFile[]>;
  findWithoutOrganization(updatedBefore: Date, limit: number): Promise<ReclaimableFile[]>;
  findDeleted(scan: FileScan): Promise<DeletedFile[]>;
  findAwaitingVerification(scan: FileScan): Promise<UnverifiedFile[]>;
  claim(file: ReclaimableFile, visibility: FileVisibility): Promise<boolean>;
  remove(id: string): Promise<void>;
}
