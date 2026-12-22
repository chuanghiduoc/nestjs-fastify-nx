import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Type } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Test } from '@nestjs/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { VerificationRetentionService } from '@nestjs-fastify-nx/infra/auth';
import { DatabaseVacuumService, PrismaService } from '@nestjs-fastify-nx/infra/database';
import { OutboxRetentionService } from '@nestjs-fastify-nx/infra/messaging';
import { DeadLetterMonitorService } from '@nestjs-fastify-nx/infra/redis';
import { LeaderJobRunner } from '../leadership/leader-job.runner';
import { SchedulerLeaderService } from '../leadership/scheduler-leader.service';

const CRON_METADATA = 'SCHEDULE_CRON_OPTIONS';
const TASK_SUFFIX = '.task.ts';
const PROBE_OF_EACH_REPLICA = 'HeartbeatTask';

type CronTask = Record<string, () => Promise<void>>;

function cronMethodsOf(task: Type<CronTask>): string[] {
  return Object.getOwnPropertyNames(task.prototype).filter((method) =>
    Reflect.hasMetadata(CRON_METADATA, task.prototype[method]),
  );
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
});
