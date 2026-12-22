import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DeadLetterMonitorService } from './dead-letter-monitor.service';

@Module({
  imports: [ConfigModule],
  providers: [DeadLetterMonitorService],
  exports: [DeadLetterMonitorService],
})
export class DeadLetterMonitorModule {}
