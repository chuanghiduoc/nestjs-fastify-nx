import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import {
  type DeadLetterEnvelope,
  closeQueueQuietly,
  dlqJobIdFor,
  dlqNameFor,
  QUEUE_COMMAND_OPTIONS,
  QUEUE_PRODUCER_OPTIONS,
  routeFailedJobToDlq,
} from '@nestjs-fastify-nx/infra/redis';
import { QUEUE_NAMES, positiveIntEnv } from '@nestjs-fastify-nx/shared';
import { SchedulerLeaderService } from '../leadership/scheduler-leader.service';
import type { SchedulerEnvConfig } from '../../config/env.validation';

type DlqMonitorEnv = Pick<
  SchedulerEnvConfig,
  'REDIS_QUEUE_HOST' | 'REDIS_QUEUE_PORT' | 'REDIS_QUEUE_PREFIX' | 'REDIS_QUEUE_PASSWORD'
>;

// Cap the per-queue scan so one enormous failed set can't stall a reconcile tick.
const RECONCILE_SCAN_LIMIT = 1000;

// Emits structured warn logs for alerting (Loki/Datadog). DLQ breach signals SMTP/S3/template failure.
@Injectable()
export class DlqMonitorTask implements OnApplicationShutdown {
  private readonly logger = new Logger(DlqMonitorTask.name);
  private readonly threshold = positiveIntEnv('DLQ_ALERT_THRESHOLD', 10);
  // Each source queue paired with its DLQ. Source queues are needed by reconcile(); the DLQs by check().
  private readonly pairs: { source: Queue; dlq: Queue }[];
  // Skip a tick if the previous one is still running (slow Redis) — @nestjs/schedule won't serialize.
  private running = false;
  private reconcileRunning = false;

  constructor(
    config: ConfigService<DlqMonitorEnv, true>,
    private readonly leadership: SchedulerLeaderService,
  ) {
    const connection = {
      ...QUEUE_COMMAND_OPTIONS,
      host: config.get('REDIS_QUEUE_HOST', { infer: true }),
      port: config.get('REDIS_QUEUE_PORT', { infer: true }),
      password: config.get('REDIS_QUEUE_PASSWORD', { infer: true }),
    };
    const prefix = config.get('REDIS_QUEUE_PREFIX', { infer: true });

    // Own connections directly (not via BullModule) to avoid registering a worker at boot.
    this.pairs = Object.values(QUEUE_NAMES).map((name) => ({
      source: new Queue(name, { connection, prefix, ...QUEUE_PRODUCER_OPTIONS }),
      dlq: new Queue(dlqNameFor(name), { connection, prefix, ...QUEUE_PRODUCER_OPTIONS }),
    }));
  }

  @Cron(CronExpression.EVERY_MINUTE, { timeZone: 'UTC' })
  async check(): Promise<void> {
    if (!this.leadership.isLeader() || this.running) return;
    this.running = true;
    try {
      for (const { dlq } of this.pairs) await this.warnAboveThreshold(dlq);
    } finally {
      this.running = false;
    }
  }

  private async warnAboveThreshold(dlq: Queue): Promise<void> {
    try {
      const counts = await dlq.getJobCounts('waiting', 'failed');
      const total = (counts['waiting'] ?? 0) + (counts['failed'] ?? 0);
      if (total >= this.threshold) {
        this.logger.warn(
          `DLQ "${dlq.name}" has ${total} job(s) (>= threshold ${this.threshold}); manual triage required`,
        );
      }
    } catch (err) {
      this.logger.error({ err, queue: dlq.name }, 'Failed to count DLQ');
    }
  }

  // Safety net for the real-time DeadLetterRouter (a worker @QueueEventsListener): its QueueEvents
  // stream reads from '$' with no checkpoint, so a `failed` event emitted while the worker is
  // restarting/deploying is missed and never dead-lettered. This periodically sweeps each source
  // queue's terminal-failed jobs and routes any that never reached the DLQ. routeFailedJobToDlq is
  // idempotent (jobId `dlq__<id>`); the pre-check just avoids redundant work and log noise.
  @Cron(CronExpression.EVERY_5_MINUTES, { timeZone: 'UTC' })
  async reconcile(): Promise<void> {
    if (!this.leadership.isLeader() || this.reconcileRunning) return;
    this.reconcileRunning = true;
    try {
      await Promise.all(this.pairs.map(({ source, dlq }) => this.reconcilePair(source, dlq)));
    } finally {
      this.reconcileRunning = false;
    }
  }

  private async dropRecovered(source: Queue, dlq: Queue): Promise<void> {
    try {
      const entries = await dlq.getJobs(['waiting', 'failed'], 0, RECONCILE_SCAN_LIMIT - 1);
      for (const entry of entries) {
        const { originalJobId } = entry.data as DeadLetterEnvelope;
        const original = await source.getJob(originalJobId);
        if (!original || !(await original.isCompleted())) continue;
        await entry.remove();
        this.logger.log(
          { queue: source.name, jobId: originalJobId },
          'Removed a DLQ entry because a later run of its job succeeded',
        );
      }
    } catch (err) {
      this.logger.error({ err, queue: source.name }, 'DLQ recovered-entry cleanup failed');
    }
  }

  private async reconcilePair(source: Queue, dlq: Queue): Promise<void> {
    await this.dropRecovered(source, dlq);
    let failed: Awaited<ReturnType<Queue['getFailed']>>;
    try {
      failed = await source.getFailed(0, RECONCILE_SCAN_LIMIT - 1);
    } catch (err) {
      this.logger.error({ err, queue: source.name }, 'DLQ reconcile scan failed');
      return;
    }
    // No silent cap: if the failed set fills the scan window, older/newer entries beyond it are
    // not reconciled this tick. Surfaces the invariant (keep removeOnFail.count <= this limit).
    if (failed.length >= RECONCILE_SCAN_LIMIT) {
      this.logger.warn(
        `DLQ reconcile hit the ${RECONCILE_SCAN_LIMIT}-job scan window for "${source.name}"; a larger failed backlog may not be fully reconciled`,
      );
    }
    const candidates = failed.flatMap((job) =>
      job.id === undefined ? [] : [{ jobId: String(job.id), failedReason: job.failedReason }],
    );

    let alreadyRouted: Set<string>;
    try {
      const present = await Promise.all(candidates.map((c) => dlq.getJob(dlqJobIdFor(c.jobId))));
      alreadyRouted = new Set(candidates.filter((_, i) => present[i]).map((c) => c.jobId));
    } catch (err) {
      this.logger.warn({ err, queue: source.name }, 'DLQ reconcile bulk pre-check failed');
      alreadyRouted = new Set();
    }

    for (const { jobId, failedReason } of candidates) {
      if (alreadyRouted.has(jobId)) continue;
      try {
        await routeFailedJobToDlq(
          source,
          dlq,
          { jobId, failedReason: failedReason ?? 'reconciled: missed failed event' },
          this.logger,
        );
      } catch (err) {
        this.logger.error({ err, queue: source.name, jobId }, 'DLQ reconcile route failed');
      }
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const queues = this.pairs.flatMap(({ source, dlq }) => [source, dlq]);
    await Promise.all(queues.map((queue) => closeQueueQuietly(queue)));
  }
}
