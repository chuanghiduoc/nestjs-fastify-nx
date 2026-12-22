import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { LeaderJobRunner } from './leader-job.runner';
import type { SchedulerLeaderService } from './scheduler-leader.service';

function setup() {
  const isLeader = vi.fn().mockReturnValue(true);
  const runAsSystem = vi.fn((work: () => Promise<unknown>) => work());
  const runner = new LeaderJobRunner(
    { isLeader } as unknown as SchedulerLeaderService,
    { runAsSystem } as unknown as PrismaService,
  );
  return { runner, isLeader, runAsSystem };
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

  it('logs a failure and lets the next tick run', async () => {
    const { runner } = setup();
    const failure = new Error('blip');
    const error = vi.spyOn(runner['logger'], 'error').mockImplementation(() => undefined);
    const job = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);

    await expect(runner.run('Test job', job)).resolves.toBeUndefined();
    await runner.run('Test job', job);

    expect(error).toHaveBeenCalledExactlyOnceWith({ err: failure }, 'Test job failed');
    expect(job).toHaveBeenCalledTimes(2);
  });
});
