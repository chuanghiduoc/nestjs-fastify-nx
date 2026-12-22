import { readdirSync } from 'node:fs';
import type { Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CommandBus } from '@nestjs/cqrs';
import { Test } from '@nestjs/testing';
import type * as BullMq from 'bullmq';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { VerificationRetentionService } from '@nestjs-fastify-nx/infra/auth';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { OutboxRetentionService } from '@nestjs-fastify-nx/infra/messaging';
import { LocalStorageAdapter, STORAGE_PORT } from '@nestjs-fastify-nx/infra/storage';
import { LeaderJobRunner } from '../leadership/leader-job.runner';
import { SchedulerLeaderService } from '../leadership/scheduler-leader.service';

const CRON_METADATA = 'SCHEDULE_CRON_OPTIONS';
const TASK_SUFFIX = '.task.ts';
const PROBE_OF_EACH_REPLICA = 'HeartbeatTask';

vi.mock('pg', () => ({
  Client: class {
    connect = () => Promise.resolve();
    query = () => Promise.resolve();
    end = () => Promise.resolve();
  },
}));

vi.mock('bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof BullMq>()),
  Queue: class {
    getJobCounts = () => Promise.resolve({});
    getJobs = () => Promise.resolve([]);
    getFailed = () => Promise.resolve([]);
  },
}));

type CronTask = Record<string, () => Promise<void>>;

function cronMethodsOf(task: Type<CronTask>): string[] {
  return Object.getOwnPropertyNames(task.prototype).filter((method) =>
    Reflect.hasMetadata(CRON_METADATA, task.prototype[method]),
  );
}

async function loadTasks(): Promise<Type<CronTask>[]> {
  const names = readdirSync(__dirname)
    .filter((file) => file.endsWith(TASK_SUFFIX))
    .map((file) => file.slice(0, -TASK_SUFFIX.length));
  const modules = await Promise.all(
    names.map((name) => import(`./${name}.task.ts`) as Promise<Record<string, Type<CronTask>>>),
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
    const storage = Object.create(LocalStorageAdapter.prototype) as LocalStorageAdapter;
    Object.assign(storage, { deleteObjectsOlderThan: () => Promise.resolve(0) });
    const done = () => Promise.resolve(0);
    const scheduler = await Test.createTestingModule({
      providers: [
        ...tasks,
        LeaderJobRunner,
        { provide: SchedulerLeaderService, useValue: { isLeader: () => true } },
        { provide: PrismaService, useValue: { runAsSystem } },
        { provide: ConfigService, useValue: { get: () => 1 } },
        { provide: CommandBus, useValue: { execute: done } },
        {
          provide: OutboxRetentionService,
          useValue: { purgeProcessed: done, purgeParked: done },
        },
        { provide: VerificationRetentionService, useValue: { purgeExpired: done } },
        { provide: STORAGE_PORT, useValue: storage },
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
