import { Module } from '@nestjs/common';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { MessagingModule } from '@nestjs-fastify-nx/infra/messaging';
import { BanUserHandler } from './application/commands/ban-user';
import { UnbanUserHandler } from './application/commands/unban-user';
import { USER_REPOSITORY_PORT } from './domain/ports/user-repository.port';
import { PrismaUserRepository } from './infrastructure/repositories/prisma-user.repository';
import { UserBansController } from './presentation/controllers/user-bans.controller';

@Module({
  imports: [DatabaseModule, MessagingModule],
  controllers: [UserBansController],
  providers: [
    { provide: USER_REPOSITORY_PORT, useClass: PrismaUserRepository },
    BanUserHandler,
    UnbanUserHandler,
  ],
})
export class UserBansModule {}
