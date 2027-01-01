import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { withTimeout } from '@nestjs-fastify-nx/shared';
import { SchedulerLeaderService } from './scheduler-leader.service';

const SHUTDOWN_DRAIN_TIMEOUT_MS = 20_000;

export const REPORT_CRON_FAILURE = Symbol('REPORT_CRON_FAILURE');
export type ReportCronFailure = (error: unknown, tags: { cron: string }) => void;

@Injectable()
export class LeaderJobRunner implements OnModuleDestroy {
  private readonly logger = new Logger(LeaderJobRunner.name);
  // @nestjs/schedule does not serialize overlapping ticks. If a run outlasts its interval (e.g. slow
  // S3), the next tick would run concurrently and double the S3/DB work — this map skips it without
  // blocking the other (independent) jobs.
  private readonly running = new Map<string, Promise<void>>();
  private stopping = false;

  constructor(
    private readonly leadership: SchedulerLeaderService,
    private readonly prisma: PrismaService,
    @Inject(REPORT_CRON_FAILURE) private readonly reportFailure: ReportCronFailure,
  ) {}

  async run(label: string, job: () => Promise<unknown>): Promise<void> {
    if (this.stopping || !this.leadership.isLeader() || this.running.has(label)) return;
    const run = this.execute(label, job);
    this.running.set(label, run);
    await run;
    this.running.delete(label);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    try {
      await withTimeout(
        Promise.all(this.running.values()),
        SHUTDOWN_DRAIN_TIMEOUT_MS,
        'Scheduled job drain',
      );
    } catch (err) {
      this.logger.warn(
        { err, jobs: [...this.running.keys()] },
        'Scheduled jobs still ran at the shutdown deadline',
      );
    }
  }

  private async execute(label: string, job: () => Promise<unknown>): Promise<void> {
    try {
      await this.prisma.runAsSystem(job);
    } catch (err) {
      this.logger.error({ err }, `${label} failed`);
      this.reportFailure(err, { cron: label });
    }
  }
}
