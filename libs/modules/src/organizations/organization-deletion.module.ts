import { Module } from '@nestjs/common';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { MessagingModule } from '@nestjs-fastify-nx/infra/messaging';
import { ORGANIZATION_REPOSITORY } from './domain/ports/organization-repository.port';
import { ORGANIZATION_DELETION_REPOSITORY } from './domain/ports/organization-deletion-repository.port';
import { ORGANIZATION_DELETION_DISPATCHER } from './application/ports/organization-deletion.dispatcher';
import { PrismaOrganizationRepository } from './infrastructure/repositories/prisma-organization.repository';
import { PrismaOrganizationDeletionRepository } from './infrastructure/repositories/prisma-organization-deletion.repository';
import { MailOrganizationDeletionDispatcher } from './infrastructure/dispatchers/mail-organization-deletion.dispatcher';
import { RequestOrganizationDeletionHandler } from './application/commands/request-organization-deletion';
import { ConfirmOrganizationDeletionHandler } from './application/commands/confirm-organization-deletion';
import { CancelOrganizationDeletionHandler } from './application/commands/cancel-organization-deletion';
import { GetOrganizationDeletionHandler } from './application/queries/get-organization-deletion';
import { OrganizationDeletionController } from './presentation/controllers/organization-deletion.controller';

@Module({
  imports: [DatabaseModule, MessagingModule],
  controllers: [OrganizationDeletionController],
  providers: [
    { provide: ORGANIZATION_REPOSITORY, useClass: PrismaOrganizationRepository },
    { provide: ORGANIZATION_DELETION_REPOSITORY, useClass: PrismaOrganizationDeletionRepository },
    { provide: ORGANIZATION_DELETION_DISPATCHER, useClass: MailOrganizationDeletionDispatcher },
    RequestOrganizationDeletionHandler,
    ConfirmOrganizationDeletionHandler,
    CancelOrganizationDeletionHandler,
    GetOrganizationDeletionHandler,
  ],
})
export class OrganizationDeletionModule {}
