import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { SchedulerLeaderService } from './scheduler-leader.service';

@Injectable()
export class LeaderJobRunner {
  private readonly logger = new Logger(LeaderJobRunner.name);
  // @nestjs/schedule does not serialize overlapping ticks. If a run outlasts its interval (e.g. slow
  // S3), the next tick would run concurrently and double the S3/DB work — this set skips it without
  // blocking the other (independent) jobs.
  private readonly running = new Set<string>();

  constructor(
    private readonly leadership: SchedulerLeaderService,
    private readonly prisma: PrismaService,
  ) {}

  async run(label: string, job: () => Promise<unknown>): Promise<void> {
    if (!this.leadership.isLeader() || this.running.has(label)) return;
    this.running.add(label);
    try {
      await this.prisma.runAsSystem(job);
    } catch (err) {
      this.logger.error({ err }, `${label} failed`);
    } finally {
      this.running.delete(label);
    }
  }
}
