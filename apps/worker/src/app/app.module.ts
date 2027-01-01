import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CqrsModule } from '@nestjs/cqrs';
import { ClsModule } from 'nestjs-cls';
import { LoggerModule } from 'nestjs-pino';
import { CqrsInstrumentationInitializer } from '@nestjs-fastify-nx/core';
import {
  DeadLetterModule,
  QueueConsumers,
  RedisQueueCommandsModule,
} from '@nestjs-fastify-nx/infra/redis';
import { StorageModule } from '@nestjs-fastify-nx/infra/storage';
import { DatabaseModule, RowSecurityCheckService } from '@nestjs-fastify-nx/infra/database';
import { QUEUE_NAMES } from '@nestjs-fastify-nx/shared';
import {
  LivenessProbeService,
  TracingShutdown,
  buildPinoLoggerConfig,
  reportFailure,
} from '@nestjs-fastify-nx/infra/observability';
import { UploadVerificationModule } from '@nestjs-fastify-nx/modules/upload';
import { EmailNotificationProcessor } from './processors/email-notification.processor';
import { UploadVerificationProcessor } from './processors/upload-verification.processor';
import { MailModule } from '@nestjs-fastify-nx/infra/mail';
import { validateWorkerConfig } from '../config/env.validation';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateWorkerConfig }),
    ClsModule.forRoot({ global: true }),
    LoggerModule.forRoot(buildPinoLoggerConfig()),
    // Registers VerifyUploadHandler, which the upload processor dispatches to — the api and this
    // worker therefore run the same stored-file state machine instead of two copies.
    CqrsModule.forRoot(),
    DatabaseModule,
    RedisQueueCommandsModule,
    StorageModule,
    UploadVerificationModule,
    // Worker is the single owner of the DLQ router for these queues.
    // forFeature() also registers the source queue with BullMQ, so no
    // separate BullModule.registerQueue is needed.
    DeadLetterModule.forFeature(QUEUE_NAMES.EMAIL_NOTIFICATION),
    DeadLetterModule.forFeature(QUEUE_NAMES.UPLOAD_VERIFICATION),
    MailModule,
  ],
  providers: [
    TracingShutdown,
    RowSecurityCheckService,
    CqrsInstrumentationInitializer,
    EmailNotificationProcessor,
    UploadVerificationProcessor,
    {
      provide: LivenessProbeService,
      useFactory: () =>
        new LivenessProbeService({ probeFile: '/tmp/worker-alive', name: 'Worker' }),
    },
  ],
})
export class AppModule {
  constructor(private readonly queues: QueueConsumers) {}

  onApplicationBootstrap(): void {
    this.queues.start(reportFailure);
  }
}
