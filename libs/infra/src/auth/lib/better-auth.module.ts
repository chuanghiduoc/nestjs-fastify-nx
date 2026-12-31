import { Global, Module } from '@nestjs/common';
import type { DynamicModule, FactoryProvider } from '@nestjs/common';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { I18nService } from 'nestjs-i18n';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { QUEUE_NAMES, type EmailNotificationPayload } from '@nestjs-fastify-nx/shared';
import { createAuthMailDispatcher } from './auth-mail-dispatcher';
import { createBetterAuth, resolveFrontendBase } from './better-auth.config';
import { BETTER_AUTH_INSTANCE } from './better-auth-instance.token';
import { BetterAuthGuard } from './better-auth.guard';
import { ApiKeyGuard } from './api-key.guard';
import { RolesGuard } from './roles.guard';
import { TransactionalEmails } from './transactional-emails';
import { AUTH_POLICIES } from './auth-policies';
import type { AuthPolicies } from './auth-policies';

@Global()
@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.EMAIL_NOTIFICATION })],
  providers: [
    {
      provide: BETTER_AUTH_INSTANCE,
      useFactory: (
        prisma: PrismaService,
        emailQueue: Queue<EmailNotificationPayload>,
        i18n: I18nService,
        policies: AuthPolicies,
      ) => createBetterAuth(prisma.db, createAuthMailDispatcher(emailQueue), i18n, policies),
      inject: [
        PrismaService,
        getQueueToken(QUEUE_NAMES.EMAIL_NOTIFICATION),
        I18nService,
        AUTH_POLICIES,
      ],
    },
    {
      provide: TransactionalEmails,
      useFactory: (emailQueue: Queue<EmailNotificationPayload>, i18n: I18nService) =>
        new TransactionalEmails({
          mail: createAuthMailDispatcher(emailQueue),
          i18n,
          frontendBase: resolveFrontendBase(),
        }),
      inject: [getQueueToken(QUEUE_NAMES.EMAIL_NOTIFICATION), I18nService],
    },
    BetterAuthGuard,
    ApiKeyGuard,
    RolesGuard,
  ],
  exports: [BETTER_AUTH_INSTANCE, TransactionalEmails, BetterAuthGuard, ApiKeyGuard, RolesGuard],
})
export class BetterAuthModule {
  static forRoot(
    policies: Pick<FactoryProvider<AuthPolicies>, 'inject' | 'useFactory'>,
  ): DynamicModule {
    return {
      module: BetterAuthModule,
      providers: [{ ...policies, provide: AUTH_POLICIES }],
      exports: [AUTH_POLICIES],
    };
  }
}
