import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { dlqNameFor } from '@nestjs-fastify-nx/infra/redis';
import { QUEUE_NAMES } from '@nestjs-fastify-nx/shared';
import { MetricsService } from './metrics.service';
import { MetricsLeaderService } from './metrics-leader.service';

@Injectable()
export class DlqDepthCollector implements OnModuleInit {
  private readonly logger = new Logger(DlqDepthCollector.name);

  constructor(
    @InjectQueue(dlqNameFor(QUEUE_NAMES.EMAIL_NOTIFICATION)) private readonly emailDlq: Queue,
    @InjectQueue(dlqNameFor(QUEUE_NAMES.UPLOAD_VERIFICATION)) private readonly uploadDlq: Queue,
    private readonly metrics: MetricsService,
    private readonly leader: MetricsLeaderService,
  ) {}

  onModuleInit(): void {
    this.leader.onLeadershipLost(() => this.metrics.bullmqDlqDepth.reset());
  }

  @Interval(30_000)
  async collect(): Promise<void> {
    if (!this.leader.isLeader()) return;

    for (const dlq of [this.emailDlq, this.uploadDlq]) {
      try {
        const counts = await dlq.getJobCounts('waiting', 'failed');
        if (!this.leader.isLeader()) return;
        this.metrics.bullmqDlqDepth
          .labels(dlq.name)
          .set((counts['waiting'] ?? 0) + (counts['failed'] ?? 0));
      } catch (err) {
        this.logger.warn({ err, queue: dlq.name }, 'DLQ depth collector failed');
      }
    }
  }
}
