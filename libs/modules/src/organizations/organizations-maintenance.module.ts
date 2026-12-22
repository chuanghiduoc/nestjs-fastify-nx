import { Module } from '@nestjs/common';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { INVITATION_REPOSITORY } from './domain/ports/invitation-repository.port';
import { PrismaInvitationRepository } from './infrastructure/repositories/prisma-invitation.repository';
import { PurgeExpiredInvitationsHandler } from './application/commands/purge-expired-invitations';

@Module({
  imports: [DatabaseModule],
  providers: [
    { provide: INVITATION_REPOSITORY, useClass: PrismaInvitationRepository },
    PurgeExpiredInvitationsHandler,
  ],
})
export class OrganizationsMaintenanceModule {}
