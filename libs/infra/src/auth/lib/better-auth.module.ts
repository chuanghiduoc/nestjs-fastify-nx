import { Global, Module } from '@nestjs/common';
import type { DynamicModule, FactoryProvider } from '@nestjs/common';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { I18nService } from 'nestjs-i18n';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { QUEUE_NAMES } from '@nestjs-fastify-nx/shared';
import { createAuthMailDispatcher } from './auth-mail-dispatcher';
import { createBetterAuth } from './better-auth.config';
import { BETTER_AUTH_INSTANCE } from './better-auth-instance.token';
import { BetterAuthGuard } from './better-auth.guard';
import { ApiKeyGuard } from './api-key.guard';
import { RolesGuard } from './roles.guard';
import { AUTH_SESSION_POLICY } from './auth-session-policy';
import type { AuthSessionPolicy } from './auth-session-policy';

@Global()
@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.EMAIL_NOTIFICATION })],
  providers: [
    {
      provide: BETTER_AUTH_INSTANCE,
      useFactory: (
        prisma: PrismaService,
        emailQueue: Queue,
        i18n: I18nService,
        sessionPolicy: AuthSessionPolicy,
      ) => createBetterAuth(prisma.db, createAuthMailDispatcher(emailQueue), i18n, sessionPolicy),
      inject: [
        PrismaService,
        getQueueToken(QUEUE_NAMES.EMAIL_NOTIFICATION),
        I18nService,
        AUTH_SESSION_POLICY,
      ],
    },
    BetterAuthGuard,
    ApiKeyGuard,
    RolesGuard,
  ],
  exports: [BETTER_AUTH_INSTANCE, BetterAuthGuard, ApiKeyGuard, RolesGuard],
})
export class BetterAuthModule {
  static forRoot(
    sessionPolicy: Pick<FactoryProvider<AuthSessionPolicy>, 'inject' | 'useFactory'>,
  ): DynamicModule {
    return {
      module: BetterAuthModule,
      providers: [{ ...sessionPolicy, provide: AUTH_SESSION_POLICY }],
    };
  }
}
