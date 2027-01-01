export {
  RedisQueueModule,
  RedisQueueCommandsModule,
  REDIS_QUEUE_CLIENT,
} from './lib/redis-queue.module';
export { QueueConsumers, QueueProcessor, type ReportJobFailure } from './lib/queue-consumers';
export { QUEUE_COMMAND_OPTIONS, QUEUE_PRODUCER_OPTIONS } from './lib/queue-connection';
export { DeadLetterModule, dlqNameFor } from './lib/dead-letter.module';
export { DeadLetterMonitorModule } from './lib/dead-letter-monitor.module';
export { DeadLetterMonitorService } from './lib/dead-letter-monitor.service';
export {
  createDeadLetterRouterClass,
  dlqJobIdFor,
  routeFailedJobToDlq,
} from './lib/dead-letter-router';
export type { DeadLetterEnvelope } from './lib/dead-letter-router';
export {
  RedisLeaderLease,
  LEASE_TTL_MS,
  LEASE_RENEW_INTERVAL_MS,
  type RedisLeaderLeaseOptions,
} from './lib/redis-leader-lease';
export { closeQuietly, closeQueueQuietly } from './lib/close-quietly';
export {
  enqueueUnlessPending,
  type FinishedJobState,
  type UniqueJob,
  type UniqueJobQueue,
} from './lib/enqueue-unless-pending';
