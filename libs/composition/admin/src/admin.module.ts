import { Module } from '@nestjs/common';
import { OrganizationsModule } from '@nestjs-fastify-nx/modules/organizations';
import { AdminUsersController } from './presentation/controllers/admin-users.controller';

@Module({
  imports: [OrganizationsModule],
  controllers: [AdminUsersController],
})
export class AdminModule {}
