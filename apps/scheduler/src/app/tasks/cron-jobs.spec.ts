import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Type } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Test } from '@nestjs/testing';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { VerificationRetentionService } from '@nestjs-fastify-nx/infra/auth';
import { DatabaseVacuumService, PrismaService } from '@nestjs-fastify-nx/infra/database';
import { OutboxRetentionService } from '@nestjs-fastify-nx/infra/messaging';
import { DeadLetterMonitorService } from '@nestjs-fastify-nx/infra/redis';
import { LeaderJobRunner, REPORT_CRON_FAILURE } from '../leadership/leader-job.runner';
import { SchedulerLeaderService } from '../leadership/scheduler-leader.service';
import { CleanupTask } from './cleanup.task';

const CRON_METADATA = 'SCHEDULE_CRON_OPTIONS';
const DAY_OF_MONTH_FROM_END = -3;
const TASK_SUFFIX = '.task.ts';
const PROBE_OF_EACH_REPLICA = 'HeartbeatTask';

type CronTask = Record<string, () => Promise<void>>;

function cronMethodsOf(task: Type<CronTask>): string[] {
  return Object.getOwnPropertyNames(task.prototype).filter((method) =>
    Reflect.hasMetadata(CRON_METADATA, task.prototype[method]),
  );
}

function dayOfMonthOf(method: object): string | undefined {
  const { cronTime } = Reflect.getMetadata(CRON_METADATA, method) as { cronTime: string };
  return cronTime.split(' ').at(DAY_OF_MONTH_FROM_END);
}

async function loadTasks(): Promise<Type<CronTask>[]> {
  const urls = readdirSync(__dirname)
    .filter((file) => file.endsWith(TASK_SUFFIX))
    .map((file) => pathToFileURL(join(__dirname, file)).href);
  const modules = await Promise.all(
    urls.map((url) => import(url) as Promise<Record<string, Type<CronTask>>>),
  );
  return modules.flatMap((module) => Object.values(module));
}

describe('scheduled jobs', () => {
  let tasks: Type<CronTask>[];

  beforeAll(async () => {
    tasks = (await loadTasks()).filter((task) => task.name !== PROBE_OF_EACH_REPLICA);
  });

  it('start one time on the leader when two ticks of every job overlap', async () => {
    const started: string[] = [];
    let current = '';
    const neverEnds = new Promise<void>(() => undefined);
    const runAsSystem = async (job: () => Promise<unknown>): Promise<void> => {
      started.push(current);
      await job();
      await neverEnds;
    };
    const done = () => Promise.resolve(0);
    const scheduler = await Test.createTestingModule({
      providers: [
        ...tasks,
        LeaderJobRunner,
        { provide: SchedulerLeaderService, useValue: { isLeader: () => true } },
        { provide: PrismaService, useValue: { runAsSystem } },
        { provide: REPORT_CRON_FAILURE, useValue: vi.fn() },
        { provide: CommandBus, useValue: { execute: done } },
        {
          provide: OutboxRetentionService,
          useValue: { purgeProcessed: done, purgeParked: done },
        },
        { provide: VerificationRetentionService, useValue: { purgeExpired: done } },
        { provide: DatabaseVacuumService, useValue: { vacuum: done } },
        { provide: DeadLetterMonitorService, useValue: { check: done, reconcile: done } },
      ],
    }).compile();
    const crons = tasks.flatMap((task) => cronMethodsOf(task).map((method) => ({ task, method })));

    for (const { task, method } of [...crons, ...crons]) {
      current = `${task.name}.${method}`;
      void scheduler.get(task)[method]();
    }

    expect(crons.length).toBeGreaterThan(0);
    expect(started).toEqual(crons.map(({ task, method }) => `${task.name}.${method}`));
  });

  it('repeat within a week, so that one missed tick does not skip a month', () => {
    const daysOfMonth = tasks.flatMap((task) =>
      cronMethodsOf(task).map((method) => ({
        job: `${task.name}.${method}`,
        dayOfMonth: dayOfMonthOf(task.prototype[method]),
      })),
    );

    expect(daysOfMonth.filter(({ dayOfMonth }) => dayOfMonth !== '*')).toEqual([]);
  });

  it('repeat the partition check of a start until it succeeds one time', async () => {
    const execute = vi.fn().mockRejectedValueOnce(new Error('database restarts'));
    execute.mockResolvedValue(undefined);
    const jobs = new LeaderJobRunner(
      { isLeader: () => true } as unknown as SchedulerLeaderService,
      { runAsSystem: (job: () => Promise<unknown>) => job() } as unknown as PrismaService,
      vi.fn(),
    );
    vi.spyOn(jobs['logger'], 'error').mockImplementation(() => undefined);
    const cleanup = new CleanupTask(
      jobs,
      { execute } as unknown as CommandBus,
      {} as DatabaseVacuumService,
    );

    await expect(cleanup.onApplicationBootstrap()).resolves.toBeUndefined();
    await cleanup.ensureAuditLogPartitionsAfterStart();
    await cleanup.ensureAuditLogPartitionsAfterStart();

    expect(execute).toHaveBeenCalledTimes(2);
  });
});
