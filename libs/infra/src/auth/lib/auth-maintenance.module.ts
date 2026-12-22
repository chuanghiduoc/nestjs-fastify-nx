import { Module } from '@nestjs/common';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { VerificationRetentionService } from './verification-retention.service';

@Module({
  imports: [DatabaseModule],
  providers: [VerificationRetentionService],
  exports: [VerificationRetentionService],
})
export class AuthMaintenanceModule {}
