import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UnrecoverableError, type Job } from 'bullmq';
import type Redis from 'ioredis';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  QUEUE_NAMES,
  emailNotificationPayloadSchema,
  positiveIntEnv,
  type EmailNotificationPayload,
} from '@nestjs-fastify-nx/shared';
import { REDIS_QUEUE_CLIENT } from '@nestjs-fastify-nx/infra/redis';
import type { WorkerEnvConfig } from '../../config/env.validation';
import { MailAdapter } from '@nestjs-fastify-nx/infra/mail';
import { applyWorkerConcurrency } from './apply-worker-concurrency';

// Decorator options are evaluated while the import graph loads — i.e. BEFORE ConfigModule parses
// .env — so these are a seed value only. `applyWorkerConcurrency` re-applies the validated
// WORKER_EMAIL_CONCURRENCY at bootstrap. The limiter has no BullMQ setter (it is baked into the
// Worker at construction), so it stays load-time-only and must come from the real process env.
const EMAIL_CONCURRENCY = positiveIntEnv('WORKER_EMAIL_CONCURRENCY', 5);
const EMAIL_LIMITER_MAX = positiveIntEnv('WORKER_EMAIL_LIMITER_MAX', 100);
const EMAIL_LIMITER_DURATION_MS = positiveIntEnv('WORKER_EMAIL_LIMITER_DURATION_MS', 60_000);
// Thirty days covers outbox retention and ordinary manual-replay windows while staying bounded.
const IDEMPOTENCY_TTL_SECONDS = 30 * 24 * 60 * 60;
const SENT_MARKER_RETRY_DELAY_MS = 250;
const SENT_MARKER_RETRY_WINDOW_MS = 10 * 60_000;

// Mask local-part: logs stay grep-able by domain without exposing full addresses.
function redactEmail(addr: string): string {
  const at = addr.lastIndexOf('@');
  if (at <= 0) return '***';
  const domain = addr.slice(at);
  const local = addr.slice(0, at);
  return local.length <= 1 ? `***${domain}` : `${local[0]}***${domain}`;
}

@Processor(QUEUE_NAMES.EMAIL_NOTIFICATION, {
  concurrency: EMAIL_CONCURRENCY,
  limiter: { max: EMAIL_LIMITER_MAX, duration: EMAIL_LIMITER_DURATION_MS },
})
export class EmailNotificationProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(EmailNotificationProcessor.name);

  constructor(
    private readonly mail: MailAdapter,
    @Inject(REDIS_QUEUE_CLIENT) private readonly redis: Redis,
    private readonly config: ConfigService<WorkerEnvConfig, true>,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    applyWorkerConcurrency(
      this,
      this.config.get('WORKER_EMAIL_CONCURRENCY', { infer: true }),
      this.logger,
    );
  }

  async process(job: Job<EmailNotificationPayload>): Promise<void> {
    if (job.id === undefined) {
      throw new UnrecoverableError(
        'Email job has no id; deterministic delivery identity cannot be established',
      );
    }
    const parsed = emailNotificationPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      throw new UnrecoverableError('Email job payload does not match the wire contract');
    }
    const jobId = String(job.id);
    const { to, subject, body, correlationId } = parsed.data;
    const toMasked = redactEmail(to);
    this.logger.log(
      `Processing email job #${job.id} → to="${toMasked}" subject="${subject}" attempt=${job.attemptsMade + 1}`,
    );

    // Mark only after SMTP accepts the message. Claiming first can permanently lose an email when
    // a worker crashes between SETNX and send; BullMQ already serializes a single job execution.
    const prefix = this.config.get('REDIS_QUEUE_PREFIX', { infer: true });
    const key = `${prefix}:email:sent:${jobId}`;
    if ((await this.redis.get(key)) === '1') {
      this.logger.warn(`email job #${job.id} already sent; skipping duplicate fire`);
      return;
    }

    try {
      const messageId = `<${createHash('sha256').update(jobId).digest('hex')}@nestjs-fastify-nx.local>`;
      await this.mail.send({ to, subject, html: body, messageId });
      await this.persistSentMarker(key).catch((markerError: unknown) => {
        this.logger.error(
          { jobId: job.id, recipient: toMasked, correlationId, cause: markerError },
          'Email delivered but sent-marker persistence failed',
        );
      });
      this.logger.log(`Email job #${job.id} delivered to "${toMasked}"`);
    } catch (err) {
      this.logger.error(
        { err, jobId: job.id, to: toMasked, correlationId, attempt: job.attemptsMade + 1 },
        `Email job #${job.id} failed`,
      );
      throw err;
    }
  }

  private async persistSentMarker(key: string): Promise<void> {
    const deadline = Date.now() + SENT_MARKER_RETRY_WINDOW_MS;
    for (;;) {
      try {
        await this.redis.set(key, '1', 'EX', IDEMPOTENCY_TTL_SECONDS);
        return;
      } catch (err) {
        if (Date.now() >= deadline) throw err;
        await sleep(SENT_MARKER_RETRY_DELAY_MS);
      }
    }
  }
}
