import { Module, type Provider } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { StorageModule } from '@nestjs-fastify-nx/infra/storage';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { MessagingModule } from '@nestjs-fastify-nx/infra/messaging';
import { QUEUE_NAMES } from '@nestjs-fastify-nx/shared';
import { UploadController } from './presentation/controllers/upload.controller';
import { PresignUploadHandler } from './application/commands/presign-upload';
import { ConfirmUploadHandler } from './application/commands/confirm-upload';
import { DeleteUploadHandler } from './application/commands/delete-upload';
import { VerifyUploadHandler } from './application/commands/verify-upload';
import { UPLOAD_VERIFICATION_DISPATCHER } from './application/ports/upload-verification.dispatcher';
import { UPLOAD_LIMITS, readUploadLimits } from './application/upload-limits';
import { MALWARE_SCANNER_PORT } from './domain/ports/malware-scanner.port';
import { STORED_FILE_REPOSITORY } from './domain/ports/stored-file-repository.port';
import { ClamdMalwareScannerAdapter } from './infrastructure/scanners/clamd-malware-scanner.adapter';
import { PrismaStoredFileRepository } from './infrastructure/repositories/prisma-stored-file.repository';
import { BullMqUploadVerificationDispatcher } from './infrastructure/dispatchers/bullmq-upload-verification.dispatcher';
import { UploadPublicationService } from './application/upload-publication.service';
import { UploadFilesHandler } from './application/commands/upload-files';
import { GetUploadHandler } from './application/queries/get-upload';
import { ExpireStagedUploadsHandler } from './application/commands/expire-staged-uploads';
import { PurgeDeletedUploadsHandler } from './application/commands/purge-deleted-uploads';
import { ReclaimOrphanedUploadsHandler } from './application/commands/reclaim-orphaned-uploads';
import { ReclaimStaleUploadsHandler } from './application/commands/reclaim-stale-uploads';
import { RecoverUploadVerificationsHandler } from './application/commands/recover-upload-verifications';
import { StoredFileReclaimerService } from './application/stored-file-reclaimer.service';
import { UPLOAD_RETENTION, readUploadRetention } from './application/upload-retention';
import { STORED_FILE_MAINTENANCE_REPOSITORY } from './domain/ports/stored-file-maintenance-repository.port';
import { PrismaStoredFileMaintenanceRepository } from './infrastructure/repositories/prisma-stored-file-maintenance.repository';

const uploadLimitsProvider: Provider = {
  provide: UPLOAD_LIMITS,
  useFactory: readUploadLimits,
};

const storedFileRepositoryProvider: Provider = {
  provide: STORED_FILE_REPOSITORY,
  useClass: PrismaStoredFileRepository,
};

const uploadVerificationDispatcherProvider: Provider = {
  provide: UPLOAD_VERIFICATION_DISPATCHER,
  useClass: BullMqUploadVerificationDispatcher,
};

// Shared by the api (which owns the HTTP surface) and the worker (which verifies), so the
// stored-file state machine has a single owner.
@Module({
  imports: [DatabaseModule, StorageModule],
  providers: [
    uploadLimitsProvider,
    storedFileRepositoryProvider,
    { provide: MALWARE_SCANNER_PORT, useClass: ClamdMalwareScannerAdapter },
    VerifyUploadHandler,
  ],
})
export class UploadVerificationModule {}

@Module({
  imports: [
    DatabaseModule,
    StorageModule,
    BullModule.registerQueue({ name: QUEUE_NAMES.UPLOAD_VERIFICATION }),
  ],
  providers: [
    { provide: UPLOAD_RETENTION, useFactory: readUploadRetention },
    {
      provide: STORED_FILE_MAINTENANCE_REPOSITORY,
      useClass: PrismaStoredFileMaintenanceRepository,
    },
    uploadVerificationDispatcherProvider,
    StoredFileReclaimerService,
    ExpireStagedUploadsHandler,
    ReclaimStaleUploadsHandler,
    ReclaimOrphanedUploadsHandler,
    PurgeDeletedUploadsHandler,
    RecoverUploadVerificationsHandler,
  ],
})
export class UploadMaintenanceModule {}

@Module({
  imports: [
    DatabaseModule,
    StorageModule,
    MessagingModule,
    BullModule.registerQueue({ name: QUEUE_NAMES.UPLOAD_VERIFICATION }),
  ],
  controllers: [UploadController],
  providers: [
    uploadLimitsProvider,
    storedFileRepositoryProvider,
    uploadVerificationDispatcherProvider,
    PresignUploadHandler,
    ConfirmUploadHandler,
    DeleteUploadHandler,
    UploadPublicationService,
    UploadFilesHandler,
    GetUploadHandler,
  ],
})
export class UploadModule {}
