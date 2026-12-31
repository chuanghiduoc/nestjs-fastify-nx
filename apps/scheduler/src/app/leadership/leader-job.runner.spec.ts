import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { LeaderJobRunner, REPORT_CRON_FAILURE } from './leader-job.runner';
import { SchedulerLeaderService } from './scheduler-leader.service';

function setup() {
  const isLeader = vi.fn().mockReturnValue(true);
  const runAsSystem = vi.fn((work: () => Promise<unknown>) => work());
  const reportFailure = vi.fn();
  const runner = new LeaderJobRunner(
    { isLeader } as unknown as SchedulerLeaderService,
    { runAsSystem } as unknown as PrismaService,
    reportFailure,
  );
  return { runner, isLeader, runAsSystem, reportFailure };
}

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function startScheduler(order: string[]) {
  class Leadership {
    isLeader = () => true;
    onModuleDestroy = () => void order.push('lease released');
  }
  class Database {
    runAsSystem = (work: () => Promise<unknown>) => work();
    onApplicationShutdown = () => void order.push('database disconnected');
  }
  const scheduler = await Test.createTestingModule({
    providers: [
      { provide: SchedulerLeaderService, useClass: Leadership },
      { provide: PrismaService, useClass: Database },
      { provide: REPORT_CRON_FAILURE, useValue: vi.fn() },
      LeaderJobRunner,
    ],
  }).compile();
  await scheduler.init();
  return { scheduler, runner: scheduler.get(LeaderJobRunner) };
}

describe('LeaderJobRunner', () => {
  it('runs the job in the system scope on the leader', async () => {
    const { runner, runAsSystem } = setup();
    const job = vi.fn().mockResolvedValue(undefined);

    await runner.run('Test job', job);

    expect(job).toHaveBeenCalledOnce();
    expect(runAsSystem).toHaveBeenCalledExactlyOnceWith(job);
  });

  it('does nothing on a follower', async () => {
    const { runner, isLeader } = setup();
    isLeader.mockReturnValue(false);
    const job = vi.fn();

    await runner.run('Test job', job);

    expect(job).not.toHaveBeenCalled();
  });

  it('skips a tick while the previous run of the same job is still going', async () => {
    const { runner } = setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job = vi.fn().mockReturnValueOnce(gate).mockResolvedValue(undefined);
    const other = vi.fn().mockResolvedValue(undefined);

    const first = runner.run('Test job', job);
    await runner.run('Test job', job);
    await runner.run('Other job', other);

    expect(job).toHaveBeenCalledOnce();
    expect(other).toHaveBeenCalledOnce();

    release();
    await first;
    await runner.run('Test job', job);
    expect(job).toHaveBeenCalledTimes(2);
  });

  it('logs and reports a failure one time, and lets the next tick run', async () => {
    const { runner, reportFailure } = setup();
    const failure = new Error('blip');
    const error = vi.spyOn(runner['logger'], 'error').mockImplementation(() => undefined);
    const job = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);

    await expect(runner.run('Test job', job)).resolves.toBeUndefined();
    await runner.run('Test job', job);

    expect(error).toHaveBeenCalledExactlyOnceWith({ err: failure }, 'Test job failed');
    expect(reportFailure).toHaveBeenCalledExactlyOnceWith(failure, { cron: 'Test job' });
    expect(job).toHaveBeenCalledTimes(2);
  });

  it('finishes the running jobs before the lease and the database go away on shutdown', async () => {
    const order: string[] = [];
    const { scheduler, runner } = await startScheduler(order);
    const gate = deferred();
    const lateJob = vi.fn();
    const running = runner.run('Test job', async () => {
      await gate.promise;
      order.push('job finished');
    });

    const closing = scheduler.close();
    await vi.waitFor(() => expect(runner['stopping']).toBe(true));
    await runner.run('Late job', lateJob);
    gate.resolve();
    await Promise.all([closing, running]);

    expect(order).toEqual(['job finished', 'lease released', 'database disconnected']);
    expect(lateJob).not.toHaveBeenCalled();
  });

  it('names a job that outlasts the shutdown deadline instead of waiting for the kill signal', async () => {
    vi.useFakeTimers();
    try {
      const { runner } = setup();
      const warn = vi.spyOn(runner['logger'], 'warn').mockImplementation(() => undefined);
      void runner.run('Endless job', () => new Promise(() => undefined));

      const draining = runner.onModuleDestroy();
      await vi.advanceTimersByTimeAsync(20_000);
      await draining;

      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ jobs: ['Endless job'] }),
        'Scheduled jobs still ran at the shutdown deadline',
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
