import { Injectable } from '@nestjs/common';
import { BullRegistrar, WorkerHost } from '@nestjs/bullmq';
import { DiscoveryService } from '@nestjs/core';

export type ReportJobFailure = (error: unknown, tags: Record<string, string>) => void;

export abstract class QueueProcessor extends WorkerHost {
  abstract readonly concurrency: number;
}

@Injectable()
export class QueueConsumers {
  constructor(
    private readonly registrar: BullRegistrar,
    private readonly discovery: DiscoveryService,
  ) {}

  start(reportFailure: ReportJobFailure): void {
    this.registrar.register();
    for (const processor of this.processors()) {
      if (processor instanceof QueueProcessor) {
        processor.worker.concurrency = processor.concurrency;
      }
      processor.worker.on('failed', (job, error) => {
        if (!job?.finishedOn) return;
        reportFailure(error, {
          queue: job.queueName,
          jobName: job.name,
          jobId: String(job.id),
        });
      });
    }
  }

  private processors(): WorkerHost[] {
    const instances = this.discovery.getProviders().map(({ instance }): unknown => instance);
    return [...new Set(instances)].filter(
      (instance): instance is WorkerHost => instance instanceof WorkerHost,
    );
  }
}
