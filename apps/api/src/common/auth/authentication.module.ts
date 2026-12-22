import { Module } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { BetterAuthModule, type AuthPolicies } from '@nestjs-fastify-nx/infra/auth';
import {
  ApiKeysModule,
  AuthenticateApiKeyCommand,
  looksLikeApiKey,
} from '@nestjs-fastify-nx/modules/api-keys';
import {
  EnsurePersonalOrganizationCommand,
  OrganizationsModule,
  createOrganizationPolicy,
} from '@nestjs-fastify-nx/modules/organizations';

@Module({
  imports: [
    OrganizationsModule,
    ApiKeysModule,
    BetterAuthModule.forRoot({
      inject: [CommandBus],
      useFactory: (commands: CommandBus): AuthPolicies => ({
        session: {
          resolveOrganizationId: (userId) =>
            commands.execute(new EnsurePersonalOrganizationCommand(userId)),
        },
        organization: createOrganizationPolicy,
        apiKeys: {
          recognizes: looksLikeApiKey,
          authenticate: (presentedKey) =>
            commands.execute(new AuthenticateApiKeyCommand(presentedKey)),
        },
      }),
    }),
  ],
})
export class AuthenticationModule {}
