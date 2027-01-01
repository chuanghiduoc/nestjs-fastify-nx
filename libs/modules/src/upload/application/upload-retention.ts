import { positiveIntEnv } from '@nestjs-fastify-nx/shared';

export const UPLOAD_RETENTION = Symbol('UPLOAD_RETENTION');

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

export interface UploadRetention {
  readonly batchSize: number;
  readonly purgeMaxBatches: number;
  readonly finalizingStaleMs: number;
  readonly verifyingStaleMs: number;
  readonly rejectedRetainMs: number;
  // Grace floor so the orphan scan never claims a row still being written by an in-flight confirm()
  // whose organization was deleted mid-flight — that would delete a row while confirm() finalizes the
  // object, orphaning a committed object and 500-ing the request.
  readonly orphanGraceMs: number;
  // Recovery window for a user-initiated delete: the row and its object survive this long after
  // `deletedAt` so a mistaken delete stays reversible.
  readonly deletedRetainMs: number;
  readonly stagedRetainMs: number;
}

export function readUploadRetention(): UploadRetention {
  return {
    batchSize: positiveIntEnv('STORED_FILE_CLEANUP_BATCH_SIZE', 500),
    purgeMaxBatches: positiveIntEnv('STORED_FILE_PURGE_MAX_BATCHES', 200),
    finalizingStaleMs: positiveIntEnv('STORED_FILE_FINALIZING_STALE_MINUTES', 90) * MS_PER_MINUTE,
    verifyingStaleMs: positiveIntEnv('STORED_FILE_VERIFYING_STALE_HOURS', 24) * MS_PER_HOUR,
    rejectedRetainMs: positiveIntEnv('STORED_FILE_REJECTED_RETAIN_HOURS', 72) * MS_PER_HOUR,
    orphanGraceMs: positiveIntEnv('STORED_FILE_ORPHAN_GRACE_MINUTES', 60) * MS_PER_MINUTE,
    deletedRetainMs: positiveIntEnv('STORED_FILE_PURGE_AFTER_DAYS', 30) * MS_PER_DAY,
    stagedRetainMs: positiveIntEnv('STORAGE_ORPHAN_EXPIRY_DAYS', 1) * MS_PER_DAY,
  };
}
