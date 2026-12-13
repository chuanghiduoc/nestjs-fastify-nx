import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { HealthIndicatorResult } from '@nestjs/terminus';
import { HealthIndicatorService } from '@nestjs/terminus';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import {
  closeQueueQuietly,
  QUEUE_COMMAND_OPTIONS,
  QUEUE_PRODUCER_OPTIONS,
} from '@nestjs-fastify-nx/infra/redis';
import { withTimeout } from '@nestjs-fastify-nx/shared';
import type { EnvConfig } from '../../config/env.validation';
import { QUEUE_NAMES } from '@nestjs-fastify-nx/shared';

const PROBE_TIMEOUT_MS = 2_000;
// Sanitized marker — Redis/BullMQ internals (host, prefix, key names) must not leak into the
// public /health/dependencies response. Raw cause is logged server-side instead.
const SANITIZED_ERROR = 'probe_failed';

@Injectable()
export class BullMqHealthIndicator implements OnModuleDestroy {
  private readonly queue: Queue;
  private readonly logger = new Logger(BullMqHealthIndicator.name);

  constructor(
    private readonly healthIndicator: HealthIndicatorService,
    config: ConfigService<EnvConfig, true>,
  ) {
    const host: string = config.get('REDIS_QUEUE_HOST', { infer: true });
    const port: number = config.get('REDIS_QUEUE_PORT', { infer: true });
    const password: string | undefined = config.get('REDIS_QUEUE_PASSWORD', { infer: true });

    this.queue = new Queue(QUEUE_NAMES.EMAIL_NOTIFICATION, {
      ...QUEUE_PRODUCER_OPTIONS,
      connection: { host, port, password, ...QUEUE_COMMAND_OPTIONS },
      prefix: config.get('REDIS_QUEUE_PREFIX', { infer: true }),
    });

    this.queue.on('error', () => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    await closeQueueQuietly(this.queue);
  }

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicator.check(key);
    try {
      // getJobCounts exercises the queue end-to-end (Redis connection + prefix
      // + queue key lookup) without touching BullMQ's IRedisClient internals —
      // 5.77.x narrowed that type so `ping` is no longer publicly exposed.
      await withTimeout(this.queue.getJobCounts('waiting'), PROBE_TIMEOUT_MS, 'Health probe');
      return indicator.up();
    } catch (err) {
      this.logger.warn({ err }, 'bullmq readiness probe failed');
      return indicator.down({ error: SANITIZED_ERROR });
    }
  }
}
