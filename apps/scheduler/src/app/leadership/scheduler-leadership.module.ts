import { type DynamicModule, Global, Module } from '@nestjs/common';
import { OUTBOX_RELAY_LEADERSHIP } from '@nestjs-fastify-nx/infra/messaging';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { RedisQueueCommandsModule } from '@nestjs-fastify-nx/infra/redis';
import { LeaderJobRunner, REPORT_CRON_FAILURE, type ReportCronFailure } from './leader-job.runner';
import { SchedulerLeaderService } from './scheduler-leader.service';

@Global()
@Module({
  imports: [DatabaseModule, RedisQueueCommandsModule],
  providers: [
    SchedulerLeaderService,
    LeaderJobRunner,
    { provide: OUTBOX_RELAY_LEADERSHIP, useExisting: SchedulerLeaderService },
  ],
  exports: [SchedulerLeaderService, LeaderJobRunner, OUTBOX_RELAY_LEADERSHIP],
})
export class SchedulerLeadershipModule {
  static forRoot(reportFailure: ReportCronFailure): DynamicModule {
    return {
      module: SchedulerLeadershipModule,
      providers: [{ provide: REPORT_CRON_FAILURE, useValue: reportFailure }],
    };
  }
}
