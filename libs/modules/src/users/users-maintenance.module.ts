import { Module } from '@nestjs/common';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { INACTIVE_USER_REPOSITORY } from './domain/ports/inactive-user-repository.port';
import { PrismaInactiveUserRepository } from './infrastructure/repositories/prisma-inactive-user.repository';
import { PurgeInactiveUsersHandler } from './application/commands/purge-inactive-users';

@Module({
  imports: [DatabaseModule],
  providers: [
    { provide: INACTIVE_USER_REPOSITORY, useClass: PrismaInactiveUserRepository },
    PurgeInactiveUsersHandler,
  ],
})
export class UsersMaintenanceModule {}
