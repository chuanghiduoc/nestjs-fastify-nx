import { Inject } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  SCAN_START,
  STORED_FILE_MAINTENANCE_REPOSITORY,
  type StoredFileMaintenanceRepositoryPort,
} from '../../domain/ports/stored-file-maintenance-repository.port';
import {
  UPLOAD_VERIFICATION_DISPATCHER,
  type UploadVerificationDispatcher,
} from '../ports/upload-verification.dispatcher';

const RECOVERY_BATCH_SIZE = 100;
const RECOVERY_GRACE_MS = 30_000;

export class RecoverUploadVerificationsCommand extends Command<void> {}

@CommandHandler(RecoverUploadVerificationsCommand)
export class RecoverUploadVerificationsHandler implements ICommandHandler<
  RecoverUploadVerificationsCommand,
  void
> {
  private position = SCAN_START;

  constructor(
    @Inject(STORED_FILE_MAINTENANCE_REPOSITORY)
    private readonly files: StoredFileMaintenanceRepositoryPort,
    @Inject(UPLOAD_VERIFICATION_DISPATCHER)
    private readonly dispatcher: UploadVerificationDispatcher,
  ) {}

  async execute(): Promise<void> {
    const page = await this.files.findAwaitingVerification({
      before: new Date(Date.now() - RECOVERY_GRACE_MS),
      after: this.position,
      limit: RECOVERY_BATCH_SIZE,
    });
    for (const file of page) {
      await this.dispatcher.dispatch({
        organizationId: file.organizationId,
        key: file.key,
        bucket: file.bucket,
        declaredContentType: file.contentType,
      });
      this.position = { at: file.updatedAt, id: file.id };
    }
    if (page.length < RECOVERY_BATCH_SIZE) this.position = SCAN_START;
  }
}
