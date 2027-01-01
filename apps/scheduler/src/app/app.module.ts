import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CqrsModule } from '@nestjs/cqrs';
import { LoggerModule } from 'nestjs-pino';
import { ScheduleModule } from '@nestjs/schedule';
import { CqrsInstrumentationInitializer } from '@nestjs-fastify-nx/core';
import { DatabaseMaintenanceModule, DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { AuthMaintenanceModule } from '@nestjs-fastify-nx/infra/auth';
import { OutboxRelayModule } from '@nestjs-fastify-nx/infra/messaging';
import { DeadLetterMonitorModule } from '@nestjs-fastify-nx/infra/redis';
import {
  buildPinoLoggerConfig,
  LivenessProbeService,
  reportFailure,
  TracingShutdown,
} from '@nestjs-fastify-nx/infra/observability';
import { UsersListenersModule, UsersMaintenanceModule } from '@nestjs-fastify-nx/modules/users';
import {
  AuditLogListenersModule,
  AuditLogMaintenanceModule,
} from '@nestjs-fastify-nx/modules/audit-log';
import {
  NotificationsListenersModule,
  NotificationsMaintenanceModule,
} from '@nestjs-fastify-nx/modules/notifications';
import { OrganizationsMaintenanceModule } from '@nestjs-fastify-nx/modules/organizations';
import { SessionsMaintenanceModule } from '@nestjs-fastify-nx/modules/sessions';
import { UploadMaintenanceModule } from '@nestjs-fastify-nx/modules/upload';
import { validateSchedulerConfig } from '../config/env.validation';
import { CleanupTask } from './tasks/cleanup.task';
import { DlqMonitorTask } from './tasks/dlq-monitor.task';
import { HeartbeatTask } from './tasks/heartbeat.task';
import { InvitationCleanupTask } from './tasks/invitation-cleanup.task';
import { OrganizationCleanupTask } from './tasks/organization-cleanup.task';
import { NotificationCleanupTask } from './tasks/notification-cleanup.task';
import { OutboxCleanupTask } from './tasks/outbox-cleanup.task';
import { SchedulerLeadershipModule } from './leadership/scheduler-leadership.module';
import { SessionCleanupTask } from './tasks/session-cleanup.task';
import { StoredFileCleanupTask } from './tasks/stored-file-cleanup.task';
import { VerificationCleanupTask } from './tasks/verification-cleanup.task';
import { UploadVerificationRecoveryTask } from './tasks/upload-verification-recovery.task';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateSchedulerConfig }),
    LoggerModule.forRoot(buildPinoLoggerConfig()),
    ScheduleModule.forRoot(),
    // Outbox relay republishes domain events → AuditLogListener dispatches RecordAuditLogCommand
    // on this CommandBus. forRoot() registers the command handler across loaded modules.
    CqrsModule.forRoot(),
    DatabaseModule,
    SchedulerLeadershipModule.forRoot(reportFailure),
    OutboxRelayModule,
    // Listener-only slices live here so the outbox relay's republished
    // domain events reach @OnEvent handlers in the scheduler process. We
    // deliberately avoid importing the full feature modules (UsersModule)
    // because they pull in HTTP controllers + Better Auth guards that have
    // no place in this background worker.
    UsersListenersModule,
    AuditLogListenersModule,
    NotificationsListenersModule,
    UsersMaintenanceModule,
    SessionsMaintenanceModule,
    OrganizationsMaintenanceModule,
    NotificationsMaintenanceModule,
    AuditLogMaintenanceModule,
    UploadMaintenanceModule,
    AuthMaintenanceModule,
    DatabaseMaintenanceModule,
    DeadLetterMonitorModule,
  ],
  providers: [
    TracingShutdown,
    CleanupTask,
    DlqMonitorTask,
    HeartbeatTask,
    NotificationCleanupTask,
    InvitationCleanupTask,
    OrganizationCleanupTask,
    OutboxCleanupTask,
    {
      provide: LivenessProbeService,
      useFactory: () =>
        new LivenessProbeService({ probeFile: '/tmp/scheduler-alive', name: 'Scheduler' }),
    },
    SessionCleanupTask,
    StoredFileCleanupTask,
    VerificationCleanupTask,
    UploadVerificationRecoveryTask,
    // Tracing only here — the scheduler has no Prometheus registry, so cqrs_* metrics are
    // skipped (CqrsMetricsRecorderHolder stays unset). See CqrsInstrumentationInitializer.
    CqrsInstrumentationInitializer,
  ],
})
export class AppModule {}
