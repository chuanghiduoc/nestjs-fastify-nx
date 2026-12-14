import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { STORAGE_PORT, type StoragePort } from '@nestjs-fastify-nx/infra/storage';
import { positiveIntEnv, STORED_FILE_STATUS } from '@nestjs-fastify-nx/shared';
import { SchedulerLeaderService } from '../leadership/scheduler-leader.service';

interface CleanupCandidate {
  id: string;
  key: string;
  bucket: string;
  status: string;
  updatedAt: Date;
}

interface RetentionCandidate {
  id: string;
  key: string;
  bucket: string;
  deletedAt: Date;
}

interface ScanCursor {
  updatedAt: Date;
  id: string;
}

const FIRST_ID = '00000000-0000-0000-0000-000000000000';
const SCAN_START: ScanCursor = { updatedAt: new Date(0), id: FIRST_ID };
const PURGE_START = { deletedAt: new Date(0), id: FIRST_ID };

@Injectable()
export class StoredFileCleanupTask {
  private readonly logger = new Logger(StoredFileCleanupTask.name);
  private readonly batchSize = positiveIntEnv('STORED_FILE_CLEANUP_BATCH_SIZE', 500);
  private readonly finalizingStaleMinutes = positiveIntEnv(
    'STORED_FILE_FINALIZING_STALE_MINUTES',
    90,
  );
  private readonly verifyingStaleHours = positiveIntEnv('STORED_FILE_VERIFYING_STALE_HOURS', 24);
  private readonly rejectedRetainHours = positiveIntEnv('STORED_FILE_REJECTED_RETAIN_HOURS', 72);
  // Grace floor so the orphan scan never claims a row still being written by an in-flight confirm()
  // whose owner was hard-deleted mid-flight — that would delete a row while confirm() finalizes the
  // object, orphaning a committed object and 500-ing the request.
  private readonly orphanGraceMinutes = positiveIntEnv('STORED_FILE_ORPHAN_GRACE_MINUTES', 60);
  // Recovery window for a user-initiated delete: the row and its object survive this long after
  // `deletedAt` so a mistaken delete stays reversible.
  private readonly purgeAfterDays = positiveIntEnv('STORED_FILE_PURGE_AFTER_DAYS', 30);
  private readonly purgeMaxBatches = positiveIntEnv('STORED_FILE_PURGE_MAX_BATCHES', 200);
  // @nestjs/schedule does not serialize overlapping ticks. If a run outlasts its interval (e.g. slow
  // S3), the next tick would run concurrently and double the S3/DB work — these flags skip it.
  private cleanupRunning = false;
  private orphanRunning = false;
  private purgeRunning = false;
  private purgeCursor = PURGE_START;
  private readonly scanCursors = new Map<string, ScanCursor>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    private readonly leadership: SchedulerLeaderService,
  ) {}

  // Three separate index-friendly scans instead of one query OR-ing all conditions together: a
  // top-level OR defeats the (status, updatedAt) index because Postgres can't range-scan on a
  // condition that spans rows with different statuses in one pass, forcing a sequential scan of
  // the whole table every hour. Each query below is a single equality-then-range lookup that the
  // (status, updatedAt) index serves directly. Each scan is independently guarded so one failing
  // query doesn't skip the others on the same cron tick.
  @Cron(CronExpression.EVERY_HOUR, { timeZone: 'UTC' })
  async cleanup(): Promise<void> {
    if (!this.leadership.isLeader() || this.cleanupRunning) return;
    this.cleanupRunning = true;
    try {
      const scans: [string, string, Date][] = [
        [
          'REJECTED (retained)',
          STORED_FILE_STATUS.REJECTED,
          new Date(Date.now() - this.rejectedRetainHours * 3_600_000),
        ],
        [
          'FINALIZING (stale)',
          STORED_FILE_STATUS.FINALIZING,
          new Date(Date.now() - this.finalizingStaleMinutes * 60_000),
        ],
        [
          'VERIFYING (stale)',
          STORED_FILE_STATUS.VERIFYING,
          new Date(Date.now() - this.verifyingStaleHours * 3_600_000),
        ],
      ];

      for (const [label, status, cutoff] of scans) {
        const includeSoftDeleted = status === STORED_FILE_STATUS.REJECTED;
        await this.processCandidates(
          label,
          () => this.scanStatus(status, cutoff, includeSoftDeleted),
          !includeSoftDeleted,
        );
      }
    } finally {
      this.cleanupRunning = false;
    }
  }

  private async scanStatus(
    status: string,
    cutoff: Date,
    includeSoftDeleted: boolean,
  ): Promise<CleanupCandidate[]> {
    const cursor = this.scanCursors.get(status) ?? SCAN_START;
    const candidates = await this.prisma.db.$queryRaw<CleanupCandidate[]>`
      SELECT id, key, bucket, status, "updatedAt"
        FROM stored_files
       WHERE status = ${status} AND "updatedAt" < ${cutoff}
         AND (${includeSoftDeleted} OR "deletedAt" IS NULL)
         AND ("updatedAt", id) > (${cursor.updatedAt}, ${cursor.id}::uuid)
       ORDER BY "updatedAt", id
       LIMIT ${this.batchSize}`;
    const last = candidates.at(-1);
    if (last && candidates.length === this.batchSize) {
      this.scanCursors.set(status, { updatedAt: last.updatedAt, id: last.id });
    } else {
      this.scanCursors.delete(status);
    }
    return candidates;
  }

  // `stored_files.userId` intentionally has no FK (see schema comment) so the scheduler can still
  // see and delete S3 objects after the owning user row is hard-deleted. Detecting those orphans
  // requires an anti-join over the whole table, which can't use the (status, updatedAt) index —
  // so unlike `cleanup()` above this runs once daily rather than hourly, trading a longer
  // worst-case window before a dangling S3 object is reclaimed (non-urgent — storage cost only,
  // no correctness impact) for 24x less scan work.
  @Cron('50 3 * * *', { name: 'stored-file-orphan-purge', timeZone: 'UTC' })
  async cleanupOrphaned(): Promise<void> {
    if (!this.leadership.isLeader() || this.orphanRunning) return;
    this.orphanRunning = true;
    try {
      const orphanCutoff = new Date(Date.now() - this.orphanGraceMinutes * 60_000);
      await this.processCandidates(
        'orphaned (owner deleted)',
        () =>
          this.prisma.db.$queryRaw<CleanupCandidate[]>`
          SELECT sf.id, sf.key, sf.bucket, sf.status, sf."updatedAt"
            FROM stored_files sf
            LEFT JOIN users u ON u.id = sf."userId"
           WHERE u.id IS NULL AND sf."updatedAt" < ${orphanCutoff}
           ORDER BY sf."updatedAt"
           LIMIT ${this.batchSize}`,
      );
      await this.processCandidates(
        'orphaned (organization deleted)',
        () =>
          this.prisma.db.$queryRaw<CleanupCandidate[]>`
          SELECT sf.id, sf.key, sf.bucket, sf.status, sf."updatedAt"
            FROM stored_files sf
            LEFT JOIN organizations o ON o.id = sf."organizationId"
           WHERE o.id IS NULL AND sf."updatedAt" < ${orphanCutoff}
           ORDER BY sf."updatedAt"
           LIMIT ${this.batchSize}`,
      );
    } finally {
      this.orphanRunning = false;
    }
  }

  // Hard delete of rows a user soft-deleted. Storage first, row second: the reverse order would
  // drop the only pointer to the object and leak it in the bucket forever. A retry is safe because
  // an S3 delete of a missing key succeeds and deleteMany matches zero rows.
  @Cron('20 4 * * *', { name: 'stored-file-retention-purge', timeZone: 'UTC' })
  async purgeSoftDeleted(): Promise<void> {
    if (!this.leadership.isLeader() || this.purgeRunning) return;
    this.purgeRunning = true;
    try {
      const cutoff = new Date(Date.now() - this.purgeAfterDays * 86_400_000);
      let totalPurged = 0;

      for (let batch = 0; batch < this.purgeMaxBatches; batch++) {
        const candidates = await this.prisma.db.$queryRaw<RetentionCandidate[]>`
          SELECT id, key, bucket, "deletedAt"
            FROM stored_files
           WHERE "deletedAt" IS NOT NULL AND "deletedAt" < ${cutoff}
             AND ("deletedAt", id) > (${this.purgeCursor.deletedAt}, ${this.purgeCursor.id}::uuid)
           ORDER BY "deletedAt", id
           LIMIT ${this.batchSize}`;
        const last = candidates.at(-1);
        this.purgeCursor =
          last && candidates.length === this.batchSize
            ? { deletedAt: last.deletedAt, id: last.id }
            : PURGE_START;
        if (!last) break;

        const purged = await this.purgeBatch(candidates);
        if (purged === 0) {
          this.logger.error(
            { candidates: candidates.length },
            'Stored-file retention purge made no progress; stopping this run',
          );
          break;
        }
        totalPurged += purged;

        if (candidates.length < this.batchSize) break;
      }

      if (totalPurged > 0) this.logger.log(`Purged ${totalPurged} soft-deleted stored file(s)`);
    } catch (err) {
      this.logger.error({ err }, 'Stored-file retention purge scan failed');
    } finally {
      this.purgeRunning = false;
    }
  }

  private async purgeBatch(candidates: readonly RetentionCandidate[]): Promise<number> {
    let purged = 0;
    for (const candidate of candidates) {
      try {
        await this.storage.delete(candidate.key, candidate.bucket);
        await this.prisma.db.storedFile.deleteMany({ where: { id: candidate.id } });
        purged++;
      } catch (err) {
        this.logger.error(
          { err, fileId: candidate.id, key: candidate.key },
          'Stored-file retention purge failed',
        );
      }
    }
    return purged;
  }

  private async processCandidates(
    label: string,
    fetchCandidates: () => Promise<CleanupCandidate[]>,
    preserveSoftDeleted = false,
  ): Promise<void> {
    let candidates: CleanupCandidate[];
    try {
      candidates = await fetchCandidates();
    } catch (err) {
      this.logger.error({ err, scan: label }, 'Stored-file cleanup scan failed');
      return;
    }

    let deleted = 0;
    for (const candidate of candidates) {
      try {
        if (await this.reclaimCandidate(candidate, preserveSoftDeleted)) deleted++;
      } catch (err) {
        this.logger.error(
          { err, scan: label, fileId: candidate.id, key: candidate.key },
          'Stored-file cleanup failed',
        );
      }
    }

    if (deleted > 0) this.logger.log(`Deleted ${deleted} ${label} stored file(s)`);
  }

  private async reclaimCandidate(
    candidate: CleanupCandidate,
    preserveSoftDeleted: boolean,
  ): Promise<boolean> {
    if (isUnverified(candidate.status) && !(await this.confirmUnverifiedObject(candidate))) {
      return false;
    }

    const claimed = await this.prisma.db.storedFile.updateMany({
      where: {
        id: candidate.id,
        status: candidate.status,
        updatedAt: candidate.updatedAt,
        ...(preserveSoftDeleted ? { deletedAt: null } : {}),
      },
      data: {
        status: STORED_FILE_STATUS.REJECTED,
        ...(candidate.status === STORED_FILE_STATUS.REJECTED
          ? {}
          : { failureReason: 'Lifecycle cleanup' }),
      },
    });
    if (claimed.count === 0) return false;

    await this.storage.delete(candidate.key, candidate.bucket);
    await this.prisma.db.storedFile.delete({ where: { id: candidate.id } });
    return true;
  }

  // Never recover VERIFYING directly to READY: doing so bypasses the malware scanner. A HEAD
  // failure still skips cleanup because deleting a possibly live object would be destructive.
  private async confirmUnverifiedObject(candidate: CleanupCandidate): Promise<boolean> {
    try {
      const meta = await this.storage.head(candidate.key, candidate.bucket);
      if (meta && candidate.status === STORED_FILE_STATUS.VERIFYING) {
        this.logger.error(
          { fileId: candidate.id, key: candidate.key, updatedAt: candidate.updatedAt },
          'Stored file still waits for its malware scan; check the scanner and the verification queue',
        );
        return false;
      }
      if (meta) {
        this.logger.warn(
          { status: candidate.status, fileId: candidate.id, key: candidate.key },
          'Deleting stale unverified object',
        );
      }
      return true;
    } catch (err) {
      this.logger.warn(
        { err, status: candidate.status, fileId: candidate.id, key: candidate.key },
        'Skipping stored-file cleanup because HEAD failed',
      );
      return false;
    }
  }
}

function isUnverified(status: string): boolean {
  return status === STORED_FILE_STATUS.FINALIZING || status === STORED_FILE_STATUS.VERIFYING;
}
