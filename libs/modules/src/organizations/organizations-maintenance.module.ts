import { Module } from '@nestjs/common';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { INVITATION_REPOSITORY } from './domain/ports/invitation-repository.port';
import { PrismaInvitationRepository } from './infrastructure/repositories/prisma-invitation.repository';
import { ORGANIZATION_REPOSITORY } from './domain/ports/organization-repository.port';
import { PrismaOrganizationRepository } from './infrastructure/repositories/prisma-organization.repository';
import { PurgeMemberlessOrganizationsHandler } from './application/commands/purge-memberless-organizations';
import { PurgeExpiredInvitationsHandler } from './application/commands/purge-expired-invitations';

@Module({
  imports: [DatabaseModule],
  providers: [
    { provide: INVITATION_REPOSITORY, useClass: PrismaInvitationRepository },
    { provide: ORGANIZATION_REPOSITORY, useClass: PrismaOrganizationRepository },
    PurgeExpiredInvitationsHandler,
    PurgeMemberlessOrganizationsHandler,
  ],
})
export class OrganizationsMaintenanceModule {}
