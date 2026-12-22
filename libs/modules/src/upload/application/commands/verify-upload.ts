import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  DomainException,
  isDomainException,
  STORAGE_PORT,
  type StoragePort,
} from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import {
  STORED_FILE_REPOSITORY,
  type StoredFileRepositoryPort,
} from '../../domain/ports/stored-file-repository.port';
import {
  MALWARE_SCANNER_PORT,
  type MalwareScannerPort,
  type MalwareScanResult,
} from '../../domain/ports/malware-scanner.port';
import type { StoredFile } from '../../domain/entities/stored-file.entity';
import { UPLOAD_LIMITS, type UploadLimits } from '../upload-limits';
import { readHeadAndAssertMagicBytes } from '../ports/read-magic-bytes';
import { MALWARE_SCAN_OUTCOME, type MalwareScanOutcome } from '../../domain/malware-scan-outcome';
import { STORED_FILE_STATUS } from '../../domain/stored-file-status';

export type VerifyUploadOutcome = 'verified' | 'rejected' | 'skipped';

export interface VerifyUploadInput {
  readonly key: string;
  readonly declaredContentType: string;
  readonly bucket: string;
  readonly correlationId?: string;
  readonly finalAttempt?: boolean;
}

// Dispatched by the worker for a quarantined object. It is a command rather than worker-local logic
// so the stored-file state machine has exactly one owner.
export class VerifyUploadCommand extends Command<VerifyUploadOutcome> {
  readonly key: string;
  readonly declaredContentType: string;
  readonly bucket: string;
  readonly correlationId?: string;
  readonly finalAttempt: boolean;

  constructor(input: VerifyUploadInput) {
    super();
    this.key = input.key;
    this.declaredContentType = input.declaredContentType;
    this.bucket = input.bucket;
    this.correlationId = input.correlationId;
    this.finalAttempt = input.finalAttempt ?? false;
  }
}

interface Rejection {
  readonly failureReason: string;
  readonly log: string;
}

const SCAN_REJECTIONS = {
  infected: {
    failureReason: 'Malware scan rejected the object',
    log: 'upload-verification: infected object rejected and deleted',
  },
  incomplete: {
    failureReason: 'Malware scan could not inspect the whole object',
    log: 'upload-verification: scanner gave up inside the object — rejected and deleted',
  },
  timed_out: {
    failureReason: 'Malware scan ran out of time on the last attempt',
    log: 'upload-verification: scan ran out of time on the last attempt — rejected and deleted',
  },
} as const satisfies Partial<Record<MalwareScanResult, Rejection>>;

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
    const signatureFailure = await this.signatureFailure(command);
    if (signatureFailure) {
      this.logger.warn(
        { ...this.logContext(command), reason: signatureFailure },
        'upload-verification: signature rejected — deleting object',
      );
      return this.reject(command, signatureFailure);
    }

    const verdict = await this.scan(command);
    switch (verdict) {
      case 'timed_out':
        if (!command.finalAttempt) throw scanTimedOut();
        return this.rejectScanned(command, SCAN_REJECTIONS.timed_out);
      case 'infected':
      case 'incomplete':
        return this.rejectScanned(command, SCAN_REJECTIONS[verdict]);
      case 'unscannable':
        // ClamAV cannot scan past its own 2 GiB per-file ceiling. The object is published anyway, but
        // the row records that nothing actually inspected it — a silent READY would claim otherwise.
        this.logger.warn(
          this.logContext(command),
          'upload-verification: object exceeds the scanner limit — publishing unscanned',
        );
        return this.publish(command, MALWARE_SCAN_OUTCOME.SKIPPED_TOO_LARGE);
      case 'clean':
        return this.publish(command, MALWARE_SCAN_OUTCOME.CLEAN);
    }
  }

  private async signatureFailure(command: VerifyUploadCommand): Promise<string | undefined> {
    try {
      await readHeadAndAssertMagicBytes(
        { storage: this.storage, limits: this.limits },
        command.key,
        command.declaredContentType,
        command.bucket,
      );
      return undefined;
    } catch (err) {
      if (!isDomainException(err) || err.kind !== 'validation') throw err;
      return err.code;
    }
  }

  // Streamed, not read into a Buffer: an object here can be tens of gigabytes, and one job
  // materialising all of it would take the worker down with it. The size goes along so a scanner
  // that cannot handle the object says so before the transfer starts.
  private async scan({ key, bucket }: VerifyUploadCommand): Promise<MalwareScanResult> {
    const meta = await this.storage.head(key, bucket);
    const content = await this.storage.readStream(key, bucket);
    try {
      return await this.scanner.scan(content, { sizeBytes: meta?.size });
    } finally {
      content.close();
    }
  }

  private async publish(
    command: VerifyUploadCommand,
    scanOutcome: MalwareScanOutcome,
  ): Promise<VerifyUploadOutcome> {
    const flipped = await this.files.transitionByKey(
      command.key,
      STORED_FILE_STATUS.VERIFYING,
      STORED_FILE_STATUS.READY,
      { verifiedAt: new Date(), failureReason: null, scanOutcome },
    );
    if (!flipped) {
      // A duplicate or retried job — or a row already flipped or purged — is a safe no-op.
      this.reportSkipped(await this.files.findByKey(command.key), command);
      return 'skipped';
    }

    this.logger.log(
      this.logContext(command),
      'upload-verification: passed signature and malware scans',
    );
    return 'verified';
  }

  private rejectScanned(
    command: VerifyUploadCommand,
    { failureReason, log }: Rejection,
  ): Promise<VerifyUploadOutcome> {
    this.logger.warn(this.logContext(command), log);
    return this.reject(command, failureReason);
  }

  private async reject(
    command: VerifyUploadCommand,
    failureReason: string,
  ): Promise<VerifyUploadOutcome> {
    const { key, bucket } = command;
    const claimed = await this.files.transitionByKey(
      key,
      STORED_FILE_STATUS.VERIFYING,
      STORED_FILE_STATUS.REJECTED,
      { failureReason },
    );
    if (!claimed) {
      const record = await this.files.findByKey(key);
      if (record?.status !== STORED_FILE_STATUS.REJECTED) {
        this.reportSkipped(record, command);
        return 'skipped';
      }
    }

    await this.storage.delete(key, bucket);
    return 'rejected';
  }

  private logContext({ key, declaredContentType, correlationId }: VerifyUploadCommand) {
    return { key, declaredContentType, correlationId };
  }

  private reportSkipped(
    record: StoredFile | null,
    { key, correlationId }: VerifyUploadCommand,
  ): void {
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
