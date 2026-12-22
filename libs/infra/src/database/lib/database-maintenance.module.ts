import { Module } from '@nestjs/common';
import { DatabaseHeartbeatService } from './database-heartbeat.service';
import { DatabaseVacuumService } from './database-vacuum.service';
import { DatabaseModule } from './database.module';

@Module({
  imports: [DatabaseModule],
  providers: [DatabaseHeartbeatService, DatabaseVacuumService],
  exports: [DatabaseHeartbeatService, DatabaseVacuumService],
})
export class DatabaseMaintenanceModule {}
