import { Inject, Injectable, Logger } from '@nestjs/common';
import { STORAGE_PORT, type StoragePort } from '@nestjs-fastify-nx/core';
import { StoredFile } from '../domain/entities/stored-file.entity';
import type { StoredFileResult } from './dto/stored-file-result';
import {
  UPLOAD_VERIFICATION_DISPATCHER,
  type UploadVerificationDispatcher,
} from './ports/upload-verification.dispatcher';
import { STORED_FILE_STATUS } from '../domain/stored-file-status';

@Injectable()
export class UploadPublicationService {
  private readonly logger = new Logger(UploadPublicationService.name);

  constructor(
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(UPLOAD_VERIFICATION_DISPATCHER)
    private readonly verification: UploadVerificationDispatcher,
  ) {}

  async result(file: StoredFile, correlationId?: string): Promise<StoredFileResult> {
    await this.requestVerification(file, correlationId);
    const url = await this.downloadUrl(file).catch((err: unknown) => {
      this.logger.error({ err, fileId: file.id }, 'Download URL signing failed; returning the id');
      return undefined;
    });
    return this.describe(file, url);
  }

  async accepted(file: StoredFile, correlationId?: string): Promise<StoredFileResult> {
    await this.requestVerification(file, correlationId);
    return this.describe(file, undefined);
  }

  async current(file: StoredFile): Promise<StoredFileResult> {
    return this.describe(file, await this.downloadUrl(file));
  }

  private async requestVerification(file: StoredFile, correlationId?: string): Promise<void> {
    if (file.status === STORED_FILE_STATUS.VERIFYING) {
      await this.verification
        .dispatch({
          organizationId: file.organizationId,
          key: file.key,
          bucket: file.bucket,
          declaredContentType: file.contentType,
          correlationId,
        })
        .catch((err: unknown) => {
          this.logger.error(
            { err, fileId: file.id },
            'Upload verification enqueue failed; the recovery job will retry',
          );
        });
    }
  }

  private async downloadUrl(file: StoredFile): Promise<string | undefined> {
    if (file.status !== STORED_FILE_STATUS.READY) return undefined;
    return this.storage.getSignedUrl(file.key, undefined, file.bucket);
  }

  private describe(file: StoredFile, url: string | undefined): StoredFileResult {
    return {
      id: file.id,
      key: file.key,
      bucket: file.bucket,
      size: file.size,
      status: file.status,
      scanOutcome: file.scanOutcome,
      url,
    };
  }
}
