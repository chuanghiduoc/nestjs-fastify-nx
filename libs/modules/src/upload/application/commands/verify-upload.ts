import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { DomainException, isDomainException } from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import { MALWARE_SCAN_OUTCOME, STORED_FILE_STATUS } from '@nestjs-fastify-nx/shared';
import { STORAGE_PORT, type StoragePort } from '@nestjs-fastify-nx/infra/storage';
import {
  STORED_FILE_REPOSITORY,
  type StoredFileRepositoryPort,
} from '../../domain/ports/stored-file-repository.port';
import {
  MALWARE_SCANNER_PORT,
  type MalwareScannerPort,
} from '../../domain/ports/malware-scanner.port';
import type { StoredFile } from '../../domain/entities/stored-file.entity';
import { UPLOAD_LIMITS, type UploadLimits } from '../upload-limits';
import { readHeadAndAssertMagicBytes } from '../ports/read-magic-bytes';

export type VerifyUploadOutcome = 'verified' | 'rejected' | 'skipped';

// Dispatched by the worker for a quarantined object. It is a command rather than worker-local logic
// so the stored-file state machine has exactly one owner.
export class VerifyUploadCommand extends Command<VerifyUploadOutcome> {
  constructor(
    readonly key: string,
    readonly declaredContentType: string,
    readonly bucket: string,
    readonly correlationId?: string,
    readonly finalAttempt = false,
  ) {
    super();
  }
}

const SCAN_INCOMPLETE_REASON = 'Malware scan could not inspect the whole object';
const SCAN_TIMED_OUT_REASON = 'Malware scan ran out of time on the last attempt';

function scanTimedOut(): DomainException {
  return new DomainException({
    kind: 'unavailable',
    code: ERROR_CODES.SERVICE_UNAVAILABLE,
    title: I18N_KEYS.common.service_unavailable,
    violations: [
      { path: 'key', code: 'malware_scan_timed_out', message: 'Malware scanner ran out of time' },
    ],
  });
}

@CommandHandler(VerifyUploadCommand)
export class VerifyUploadHandler implements ICommandHandler<
  VerifyUploadCommand,
  VerifyUploadOutcome
> {
  private readonly logger = new Logger(VerifyUploadHandler.name);

  constructor(
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(STORED_FILE_REPOSITORY) private readonly files: StoredFileRepositoryPort,
    @Inject(MALWARE_SCANNER_PORT) private readonly scanner: MalwareScannerPort,
    @Inject(UPLOAD_LIMITS) private readonly limits: UploadLimits,
  ) {}

  async execute(command: VerifyUploadCommand): Promise<VerifyUploadOutcome> {
    const { key, declaredContentType, bucket, correlationId, finalAttempt } = command;

    try {
      await readHeadAndAssertMagicBytes(
        { storage: this.storage, limits: this.limits },
        key,
        declaredContentType,
        bucket,
      );
    } catch (err) {
      if (!isDomainException(err) || err.kind !== 'validation') throw err;
      const reason = err.code;
      this.logger.warn(
        { key, declaredContentType, correlationId, reason },
        'upload-verification: signature rejected — deleting object',
      );
      return this.reject(key, bucket, reason, correlationId);
    }

    // Streamed, not read into a Buffer: an object here can be tens of gigabytes, and one job
    // materialising all of it would take the worker down with it. The size goes along so a scanner
    // that cannot handle the object says so before the transfer starts.
    const meta = await this.storage.head(key, bucket);
    const content = await this.storage.readStream(key, bucket);
    let verdict: Awaited<ReturnType<MalwareScannerPort['scan']>>;
    try {
      verdict = await this.scanner.scan(content, { sizeBytes: meta?.size });
    } finally {
      content.close();
    }
    if (verdict === 'infected') {
      this.logger.warn(
        { key, declaredContentType, correlationId },
        'upload-verification: infected object rejected and deleted',
      );
      return this.reject(key, bucket, 'Malware scan rejected the object', correlationId);
    }

    if (verdict === 'incomplete') {
      this.logger.warn(
        { key, declaredContentType, correlationId },
        'upload-verification: scanner gave up inside the object — rejected and deleted',
      );
      return this.reject(key, bucket, SCAN_INCOMPLETE_REASON, correlationId);
    }

    if (verdict === 'timed_out') {
      if (!finalAttempt) throw scanTimedOut();
      this.logger.warn(
        { key, declaredContentType, correlationId },
        'upload-verification: scan ran out of time on the last attempt — rejected and deleted',
      );
      return this.reject(key, bucket, SCAN_TIMED_OUT_REASON, correlationId);
    }

    // ClamAV cannot scan past its own 2 GiB per-file ceiling. The object is published anyway, but
    // the row records that nothing actually inspected it — a silent READY would claim otherwise.
    if (verdict === 'unscannable') {
      this.logger.warn(
        { key, declaredContentType, correlationId },
        'upload-verification: object exceeds the scanner limit — publishing unscanned',
      );
    }

    const flipped = await this.files.transitionByKey(
      key,
      STORED_FILE_STATUS.VERIFYING,
      STORED_FILE_STATUS.READY,
      {
        verifiedAt: new Date(),
        failureReason: null,
        scanOutcome:
          verdict === 'unscannable'
            ? MALWARE_SCAN_OUTCOME.SKIPPED_TOO_LARGE
            : MALWARE_SCAN_OUTCOME.CLEAN,
      },
    );
    if (!flipped) {
      // A duplicate or retried job — or a row already flipped or purged — is a safe no-op.
      this.reportSkipped(await this.files.findByKey(key), key, correlationId);
      return 'skipped';
    }

    this.logger.log(
      { key, declaredContentType, correlationId },
      'upload-verification: passed signature and malware scans',
    );
    return 'verified';
  }

  private async reject(
    key: string,
    bucket: string,
    failureReason: string,
    correlationId?: string,
  ): Promise<'rejected' | 'skipped'> {
    const claimed = await this.files.transitionByKey(
      key,
      STORED_FILE_STATUS.VERIFYING,
      STORED_FILE_STATUS.REJECTED,
      { failureReason },
    );
    if (!claimed) {
      const record = await this.files.findByKey(key);
      if (record?.status === STORED_FILE_STATUS.REJECTED) {
        await this.storage.delete(key, bucket);
        return 'rejected';
      }
      this.reportSkipped(record, key, correlationId);
      return 'skipped';
    }

    await this.storage.delete(key, bucket);
    return 'rejected';
  }

  private reportSkipped(record: StoredFile | null, key: string, correlationId?: string): void {
    if (record) {
      this.logger.warn(
        { key, status: record.status, correlationId },
        'upload-verification: skipped — record not in VERIFYING state',
      );
      return;
    }
    this.logger.error(
      { key, correlationId },
      'upload-verification: skipped — no record visible to the organization of the job',
    );
  }
}
