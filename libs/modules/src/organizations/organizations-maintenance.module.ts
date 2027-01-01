import { Module } from '@nestjs/common';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { MessagingModule } from '@nestjs-fastify-nx/infra/messaging';
import { INVITATION_REPOSITORY } from './domain/ports/invitation-repository.port';
import { PrismaInvitationRepository } from './infrastructure/repositories/prisma-invitation.repository';
import { ScheduleMemberlessDeletionsHandler } from './application/commands/schedule-memberless-deletions';
import { ORGANIZATION_DELETION_REPOSITORY } from './domain/ports/organization-deletion-repository.port';
import { PrismaOrganizationDeletionRepository } from './infrastructure/repositories/prisma-organization-deletion.repository';
import { PurgeScheduledOrganizationsHandler } from './application/commands/purge-scheduled-organizations';
import { PurgeExpiredInvitationsHandler } from './application/commands/purge-expired-invitations';

@Module({
  imports: [DatabaseModule, MessagingModule],
  providers: [
    { provide: INVITATION_REPOSITORY, useClass: PrismaInvitationRepository },
    { provide: ORGANIZATION_DELETION_REPOSITORY, useClass: PrismaOrganizationDeletionRepository },
    PurgeExpiredInvitationsHandler,
    PurgeScheduledOrganizationsHandler,
    ScheduleMemberlessDeletionsHandler,
  ],
})
export class OrganizationsMaintenanceModule {}
