import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  DomainException,
  isDomainException,
  STORAGE_PORT,
  type ObjectMetadata,
  type StoragePort,
} from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import { generateId } from '@nestjs-fastify-nx/shared';
import {
  assertMimeAllowed,
  assertOwnsSourceKey,
  assertSizeWithinLimit,
  objectNotFound,
  StoredFile,
  type StoredFileProps,
} from '../../domain/entities/stored-file.entity';
import { readHeadAndAssertMagicBytes } from '../ports/read-magic-bytes';
import {
  STORED_FILE_REPOSITORY,
  type StoredFileRepositoryPort,
} from '../../domain/ports/stored-file-repository.port';
import { UPLOAD_LIMITS, type UploadLimits } from '../upload-limits';
import { UploadPublicationService } from '../upload-publication.service';
import type { StoredFileResult } from '../dto/stored-file-result';
import { STORED_FILE_STATUS } from '../../domain/stored-file-status';

function isPolicyViolation(err: unknown): boolean {
  return isDomainException(err) && err.kind === 'validation';
}

export class ConfirmUploadCommand extends Command<StoredFileResult> {
  constructor(
    readonly organizationId: string,
    readonly userId: string,
    readonly sourceKey: string,
    // Carried onto the verification job so worker logs tie back to the originating request.
    readonly correlationId?: string,
  ) {
    super();
  }
}

@CommandHandler(ConfirmUploadCommand)
export class ConfirmUploadHandler implements ICommandHandler<
  ConfirmUploadCommand,
  StoredFileResult
> {
  private readonly logger = new Logger(ConfirmUploadHandler.name);

  constructor(
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(STORED_FILE_REPOSITORY) private readonly files: StoredFileRepositoryPort,
    private readonly publication: UploadPublicationService,
    @Inject(UPLOAD_LIMITS) private readonly limits: UploadLimits,
  ) {}

  async execute(command: ConfirmUploadCommand): Promise<StoredFileResult> {
    // Ownership is checked before any storage call so a cross-user key never reaches S3.
    assertOwnsSourceKey(command.sourceKey, command);

    const existing = await this.files.findBySourceKey(command.sourceKey);
    if (existing) {
      if (
        existing.organizationId !== command.organizationId ||
        existing.userId !== command.userId
      ) {
        throw objectNotFound();
      }
      return this.recoverExisting(existing, command.correlationId);
    }

    const meta = await this.storage.head(command.sourceKey);
    if (!meta) throw objectNotFound();

    await this.validateStagedObject(command.sourceKey, meta);

    return this.publish(command, meta);
  }

  // A staged object that breaks policy is deleted before the failure propagates: leaving it would
  // keep an unvalidated blob addressable by its presigned key until the lifecycle rule expires it.
  private async validateStagedObject(sourceKey: string, meta: ObjectMetadata): Promise<void> {
    try {
      assertMimeAllowed(meta.contentType);
      assertSizeWithinLimit(meta.size, this.limits.maxFileBytes);
    } catch (err) {
      if (isPolicyViolation(err)) await this.safeDelete(sourceKey);
      throw err;
    }
  }

  private async publish(
    command: ConfirmUploadCommand,
    meta: ObjectMetadata,
  ): Promise<StoredFileResult> {
    // Publish to a fresh immutable key. The ETag precondition binds the copy to the exact object
    // version checked above, closing the HEAD/read/copy race. A replay uses this same reservation
    // and can only copy the same staged version to it.
    const dotIndex = command.sourceKey.lastIndexOf('.');
    const extension = dotIndex >= 0 ? command.sourceKey.slice(dotIndex) : '';
    const fileId = generateId();
    const finalKey = `files/${command.userId}/${fileId}${extension}`;
    const props: StoredFileProps = {
      id: fileId,
      organizationId: command.organizationId,
      userId: command.userId,
      sourceKey: command.sourceKey,
      key: finalKey,
      bucket: meta.bucket,
      contentType: meta.contentType,
      size: meta.size,
      etag: meta.etag,
      status: STORED_FILE_STATUS.FINALIZING,
    };

    const outcome = await this.files.create(props);
    if (outcome === 'duplicate') {
      const concurrent = await this.files.findBySourceKey(command.sourceKey);
      if (concurrent) {
        if (
          concurrent.organizationId !== command.organizationId ||
          concurrent.userId !== command.userId
        ) {
          throw objectNotFound();
        }
        return this.recoverExisting(concurrent, command.correlationId);
      }
      throw this.commitFailed();
    }

    const record = StoredFile.create(props);
    await this.finalize(record);
    return this.completeFinalizing(record, command.correlationId);
  }

  private async finalize(record: StoredFile): Promise<void> {
    try {
      await this.storage.finalize(record.sourceKey, record.key, record.etag, record.bucket);
    } catch (err) {
      const final = await this.storage
        .head(record.key, record.bucket)
        .catch((headError: unknown) => {
          this.logger.warn(
            { err: headError, fileId: record.id },
            'Upload finalize outcome is unknown',
          );
          return null;
        });
      if (final && this.matchesStoredMetadata(record, final)) {
        this.logger.warn(
          { fileId: record.id },
          'Recovered a completed upload copy after finalize failed',
        );
        return;
      }
      this.logger.error(
        { err, fileId: record.id },
        'Upload finalize not confirmed; keeping reservation',
      );
      throw this.commitFailed();
    }
  }

  private async recoverExisting(
    record: StoredFile,
    correlationId?: string,
  ): Promise<StoredFileResult> {
    if (record.status === STORED_FILE_STATUS.REJECTED) throw objectNotFound();

    if (record.status !== STORED_FILE_STATUS.FINALIZING) {
      return this.publication.result(record, correlationId);
    }

    const finalMeta = await this.storage.head(record.key, record.bucket);
    if (finalMeta) {
      if (!this.matchesStoredMetadata(record, finalMeta)) throw this.commitFailed();
      return this.completeFinalizing(record, correlationId);
    }

    const staged = await this.storage.head(record.sourceKey, record.bucket);
    if (!staged) throw this.inProgress();
    if (staged.etag !== record.etag || !this.matchesStoredMetadata(record, staged)) {
      throw this.sourceChanged();
    }
    if (
      !(await this.files.transition(
        record.id,
        STORED_FILE_STATUS.FINALIZING,
        STORED_FILE_STATUS.FINALIZING,
      ))
    ) {
      throw this.inProgress();
    }
    await this.finalize(record);
    return this.completeFinalizing(record, correlationId);
  }

  private matchesStoredMetadata(record: StoredFile, meta: ObjectMetadata): boolean {
    return record.size === meta.size && record.contentType === meta.contentType;
  }

  private inProgress(): DomainException {
    return new DomainException({
      kind: 'conflict',
      permanent: false,
      code: ERROR_CODES.UPLOAD_IN_PROGRESS,
      title: I18N_KEYS.common.conflict,
      violations: [
        {
          path: 'key',
          code: 'upload_in_progress',
          message: 'Upload confirmation is still in progress; retry shortly',
        },
      ],
    });
  }

  private sourceChanged(): DomainException {
    return new DomainException({
      kind: 'conflict',
      code: ERROR_CODES.UPLOAD_SOURCE_CHANGED,
      title: I18N_KEYS.common.conflict,
      violations: [
        {
          path: 'key',
          code: ERROR_CODES.UPLOAD_SOURCE_CHANGED,
          message: 'The uploaded object changed during confirmation; request a new upload',
        },
      ],
    });
  }

  private async assertFinalSignature(record: StoredFile): Promise<void> {
    try {
      await readHeadAndAssertMagicBytes(
        { storage: this.storage, limits: this.limits },
        record.key,
        record.contentType,
        record.bucket,
      );
    } catch (err) {
      if (isPolicyViolation(err)) await this.rejectFinalizing(record);
      throw err;
    }
  }

  private async rejectFinalizing(record: StoredFile): Promise<void> {
    const rejected = await this.files.transition(
      record.id,
      STORED_FILE_STATUS.FINALIZING,
      STORED_FILE_STATUS.REJECTED,
    );
    if (rejected) await this.storage.delete(record.key, record.bucket);
  }

  private async completeFinalizing(
    record: StoredFile,
    correlationId?: string,
  ): Promise<StoredFileResult> {
    if (!this.limits.malwareScanEnabled) {
      await this.assertFinalSignature(record);
    }
    const status = this.limits.malwareScanEnabled
      ? STORED_FILE_STATUS.VERIFYING
      : STORED_FILE_STATUS.READY;
    const transitioned = await this.files.transition(
      record.id,
      STORED_FILE_STATUS.FINALIZING,
      status,
    );
    if (!transitioned) {
      const current = await this.files.findById(record.id);
      if (
        !current ||
        current.status === STORED_FILE_STATUS.FINALIZING ||
        current.status === STORED_FILE_STATUS.REJECTED
      ) {
        throw this.commitFailed();
      }
      return this.publication.result(current, correlationId);
    }
    return this.publication.result(record.withStatus(status), correlationId);
  }

  // A failed delete must not mask the validation error that triggered it, but swallowing it
  // silently orphans the object until lifecycle expiry — so it is surfaced for observability.
  private async safeDelete(key: string): Promise<void> {
    await this.storage.delete(key).catch((err: unknown) => {
      this.logger.warn(
        { err, key },
        'cleanup delete failed — object orphaned until lifecycle expiry',
      );
    });
  }

  // Storage failing to copy is an infrastructure fault, not a rule the caller broke: it must stay a
  // redacted 500 rather than become a DomainException, whose kinds are all client-correctable.
  private commitFailed(): Error {
    return new Error('Failed to finalize upload');
  }
}
