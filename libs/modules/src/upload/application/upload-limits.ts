import { boolEnv, positiveIntEnv, stringEnv } from '@nestjs-fastify-nx/shared';

export const UPLOAD_LIMITS = Symbol('UPLOAD_LIMITS');

// Single source of truth for the presign policy cap, the confirm-time size check and the
// multipart upload handler's own cap, so every layer rejects at exactly the same threshold.
export const UPLOAD_DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;

const DEFAULT_MAX_ORGANIZATION_BYTES = 10 * 1024 ** 3;

// Enough to cover every signature in file-signature.ts.
export const UPLOAD_MAGIC_BYTE_COUNT = 16;

export interface UploadLimits {
  readonly maxFileBytes: number;
  readonly maxOrganizationBytes: number;
  readonly presignExpiresSeconds: number;
  readonly magicByteCount: number;
  readonly malwareScanEnabled: boolean;
  readonly bucket: string;
}

export function readUploadLimits(): UploadLimits {
  return {
    maxFileBytes: positiveIntEnv('UPLOAD_MAX_FILE_BYTES', UPLOAD_DEFAULT_MAX_FILE_BYTES),
    maxOrganizationBytes: positiveIntEnv(
      'UPLOAD_MAX_ORGANIZATION_BYTES',
      DEFAULT_MAX_ORGANIZATION_BYTES,
    ),
    presignExpiresSeconds: positiveIntEnv('UPLOAD_PRESIGN_EXPIRES_SECONDS', 300),
    magicByteCount: UPLOAD_MAGIC_BYTE_COUNT,
    malwareScanEnabled: boolEnv('MALWARE_SCANNER_ENABLED'),
    bucket: stringEnv('STORAGE_BUCKET', 'uploads'),
  };
}
