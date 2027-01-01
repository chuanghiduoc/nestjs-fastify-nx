import { Module, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CqrsModule } from '@nestjs/cqrs';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { GqlThrottlerGuard } from '../common/throttler/gql-throttler.guard';
import { SentryModule } from '@sentry/nestjs/setup';
import { CqrsInstrumentationInitializer } from '@nestjs-fastify-nx/core';
import { DatabaseModule, RowSecurityCheckService } from '@nestjs-fastify-nx/infra/database';
import { QueueConsumers, RedisQueueModule } from '@nestjs-fastify-nx/infra/redis';
import { MessagingModule } from '@nestjs-fastify-nx/infra/messaging';
import { reportFailure, TracingShutdown } from '@nestjs-fastify-nx/infra/observability';
import { StorageModule } from '@nestjs-fastify-nx/infra/storage';
import { BetterAuthGuard, ApiKeyGuard, RolesGuard } from '@nestjs-fastify-nx/infra/auth';
import { AuthorizationModule, PermissionGuard } from '@nestjs-fastify-nx/infra/authorization';
import { I18nInfraModule } from '@nestjs-fastify-nx/infra/i18n';
import { UserBansModule, UsersModule } from '@nestjs-fastify-nx/modules/users';
import { AdminModule } from '@nestjs-fastify-nx/composition-admin';
import { AuditLogModule } from '@nestjs-fastify-nx/modules/audit-log';
import {
  OrganizationDeletionModule,
  OrganizationsModule,
} from '@nestjs-fastify-nx/modules/organizations';
import { ApiKeysModule } from '@nestjs-fastify-nx/modules/api-keys';
import { NotificationsModule } from '@nestjs-fastify-nx/modules/notifications';
import { FeatureFlagsModule } from '@nestjs-fastify-nx/modules/feature-flags';
import { TermsModule } from '@nestjs-fastify-nx/modules/terms';
import { SessionsModule } from '@nestjs-fastify-nx/modules/sessions';
import { LoggingModule } from '../common/logging/logging.module';
import { HealthModule } from '../common/health/health.module';
import { ErrorDocsModule } from '../common/errors/error-docs.module';
import { MetricsModule } from '../common/metrics/metrics.module';
import { LocalStorageModule } from '../common/local-storage/local-storage.module';
import { ThrottlerModule } from '../common/throttler/throttler.module';
import { UploadModule } from '@nestjs-fastify-nx/modules/upload';
import { GraphqlModule } from '../graphql/graphql.module';
import { WebsocketModule } from '../websocket/websocket.module';
import { IdleConnectionSweeper } from '../common/http/idle-connection-sweeper';
import { GlobalExceptionFilter } from '../common/filters/global-exception.filter';
import { TimeoutInterceptor } from '../common/interceptors';
import { validateConfig } from '../config/env.validation';
import { AuthenticationModule } from '../common/auth/authentication.module';
import { AppController } from './app.controller';

@Module({
  imports: [
    SentryModule.forRoot(),
    ConfigModule.forRoot({ isGlobal: true, validate: validateConfig }),
    // Global CommandBus/QueryBus; the explorer auto-registers @CommandHandler/@QueryHandler
    // providers across all loaded modules — no manual handler wiring in controllers/resolvers.
    CqrsModule.forRoot(),
    I18nInfraModule.forRoot(),
    ThrottlerModule,
    LoggingModule,
    HealthModule,
    ErrorDocsModule,
    DatabaseModule,
    AuthorizationModule,
    RedisQueueModule,
    MessagingModule,
    StorageModule,
    // `users.registered` events are emitted by a Postgres AFTER INSERT trigger
    // on `users` (see init.sql of the init migration).
    // The trigger writes the outbox row inside the same transaction as the
    // user insert, so signup + event are atomic. The outbox relay then
    // dispatches to in-process listeners — no application-side hook needed.
    AuthenticationModule,
    UsersModule,
    UserBansModule,
    AdminModule,
    AuditLogModule,
    OrganizationsModule,
    OrganizationDeletionModule,
    ApiKeysModule,
    NotificationsModule,
    FeatureFlagsModule,
    TermsModule,
    SessionsModule,
    UploadModule,
    GraphqlModule,
    WebsocketModule,
    // Evaluated inline AFTER ConfigModule.forRoot() above, never as a module-scope const: array
    // elements evaluate in order, and forRoot() is what parses .env into process.env. Hoisting this
    // read above it made `ENABLE_METRICS=true` in a .env file silently drop the whole module.
    ...(process.env['ENABLE_METRICS'] === 'true' ? [MetricsModule] : []),
    ...(process.env['STORAGE_DRIVER'] === 'local' ? [LocalStorageModule] : []),
  ],
  controllers: [AppController],
  providers: [
    TracingShutdown,
    RowSecurityCheckService,
    { provide: APP_GUARD, useClass: GqlThrottlerGuard },
    // Before BetterAuthGuard: it verifies a presented API key and stamps the request, which lets
    // the session guard skip cookie resolution for a machine caller.
    { provide: APP_GUARD, useClass: ApiKeyGuard },
    { provide: APP_GUARD, useClass: BetterAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    // After BetterAuthGuard: it needs the resolved session to build the principal. RolesGuard
    // covers the platform-level role (staff), PermissionGuard the organization-scoped one.
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    // Aborts handlers exceeding HTTP_REQUEST_TIMEOUT_MS with a 504 so a hung await can't pin a
    // worker. Auth routes bypass the Nest pipeline (reply.hijack) and are unaffected.
    { provide: APP_INTERCEPTOR, useClass: TimeoutInterceptor },
    // Attaches tracing/metrics to the CommandBus/QueryBus singleton CqrsModule.forRoot()
    // already created above — see CqrsInstrumentationInitializer for why this can't be a
    // `{ provide: CommandBus, useClass }` DI override instead.
    CqrsInstrumentationInitializer,
    IdleConnectionSweeper,
  ],
})
export class AppModule implements OnApplicationBootstrap {
  constructor(private readonly queues: QueueConsumers) {}

  onApplicationBootstrap(): void {
    this.queues.start(reportFailure);
  }
}
