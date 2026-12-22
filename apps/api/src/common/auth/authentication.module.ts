import { Module } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { BetterAuthModule, type AuthPolicies } from '@nestjs-fastify-nx/infra/auth';
import {
  EnsurePersonalOrganizationCommand,
  OrganizationsModule,
  createOrganizationPolicy,
} from '@nestjs-fastify-nx/modules/organizations';

@Module({
  imports: [
    OrganizationsModule,
    BetterAuthModule.forRoot({
      inject: [CommandBus],
      useFactory: (commands: CommandBus): AuthPolicies => ({
        session: {
          resolveOrganizationId: (userId) =>
            commands.execute(new EnsurePersonalOrganizationCommand(userId)),
        },
        organization: createOrganizationPolicy,
      }),
    }),
  ],
})
export class AuthenticationModule {}
