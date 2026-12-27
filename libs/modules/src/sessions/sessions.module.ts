import { Global, Module } from '@nestjs/common';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { SESSION_REVOKER_PORT } from './contract';
import { SESSION_REPOSITORY } from './session-repository.port';
import { PrismaSessionRepository } from './prisma-session.repository';
import { ListMySessionsHandler } from './list-my-sessions';
import { RevokeSessionHandler } from './revoke-session';
import { RevokeOtherSessionsHandler } from './revoke-other-sessions';
import { PurgeExpiredSessionsHandler } from './purge-expired-sessions';
import { SessionRevoker } from './session-revoker';
import { SessionsController } from './sessions.controller';

@Global()
@Module({
  imports: [DatabaseModule],
  controllers: [SessionsController],
  providers: [
    { provide: SESSION_REPOSITORY, useClass: PrismaSessionRepository },
    ListMySessionsHandler,
    RevokeSessionHandler,
    RevokeOtherSessionsHandler,
    { provide: SESSION_REVOKER_PORT, useClass: SessionRevoker },
  ],
  exports: [SESSION_REVOKER_PORT],
})
export class SessionsModule {}

@Module({
  imports: [DatabaseModule],
  providers: [
    { provide: SESSION_REPOSITORY, useClass: PrismaSessionRepository },
    PurgeExpiredSessionsHandler,
  ],
})
export class SessionsMaintenanceModule {}
