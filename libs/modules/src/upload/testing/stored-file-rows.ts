import { generateId } from '@nestjs-fastify-nx/shared';
import { STORED_FILE_STATUS, type StoredFileStatus } from '../domain/stored-file-status';
import { BUCKET } from './in-memory-object-storage';

export const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
export const JPEG = Buffer.from('ffd8ff', 'hex');

export interface StoredFileRow {
  readonly id: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly sourceKey: string;
  readonly key: string;
  readonly bucket: string;
  readonly contentType: string;
  readonly size: number;
  readonly etag: string;
  readonly status: StoredFileStatus;
  readonly scanOutcome?: string;
  readonly deletedAt?: Date;
  readonly updatedAt?: Date;
}

export function fileRow(values: Partial<StoredFileRow> = {}): StoredFileRow {
  const id = generateId();
  return {
    id,
    organizationId: generateId(),
    userId: generateId(),
    sourceKey: `uploads/${id}.png`,
    key: `files/${id}.png`,
    bucket: BUCKET,
    contentType: 'image/png',
    size: PNG.length,
    etag: `etag-${id}`,
    status: STORED_FILE_STATUS.READY,
    ...values,
  };
}
