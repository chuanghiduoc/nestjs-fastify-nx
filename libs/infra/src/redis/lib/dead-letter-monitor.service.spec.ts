import { describe, it, expect, vi, type Mock } from 'vitest';
import type * as DeadLetterRouter from './dead-letter-router';

interface QueueMock {
  name: string;
  getJobCounts: Mock;
  getFailed: Mock;
  getJobs: Mock;
  getJob: Mock;
  add: Mock;
  close: Mock;
  disconnect: Mock;
}

const { routeSpy, queues } = vi.hoisted(() => ({
  routeSpy: vi.fn(),
  queues: new Map<string, QueueMock>(),
}));

vi.mock('./dead-letter-router', async (importOriginal) => {
  const actual = await importOriginal<typeof DeadLetterRouter>();
  return { ...actual, routeFailedJobToDlq: (...args: unknown[]) => routeSpy(...args) };
});

vi.mock('bullmq', () => ({
  // Regular function (not an arrow) so `new Queue(name)` is a valid constructor call; returning an
  // object makes `new` yield the mock.
  Queue: vi.fn().mockImplementation(function (name: string): QueueMock {
    const created: QueueMock = {
      name,
      getJobCounts: vi.fn().mockResolvedValue({ waiting: 0, failed: 0 }),
      getFailed: vi.fn().mockResolvedValue([]),
      getJobs: vi.fn().mockResolvedValue([]),
      getJob: vi.fn().mockResolvedValue(undefined),
      add: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
    };
    queues.set(name, created);
    return created;
  }),
}));

function q(name: string): QueueMock {
  const found = queues.get(name);
  if (!found) throw new Error(`mock queue "${name}" was not created`);
  return found;
}

import { DeadLetterMonitorService } from './dead-letter-monitor.service';

function build() {
  routeSpy.mockClear();
  queues.clear();
  const config = {
    get: vi.fn().mockReturnValue('x'),
  } as unknown as ConstructorParameters<typeof DeadLetterMonitorService>[0];
  return { monitor: new DeadLetterMonitorService(config) };
}

describe('DeadLetterMonitorService.reconcile', () => {
  it('routes a terminal-failed job that is not yet in the DLQ', async () => {
    const { monitor } = build();
    const src = q('email-notification');
    const dlq = q('email-notification.dlq');
    src.getFailed.mockResolvedValue([
      { id: 'j1', failedReason: 'boom', attemptsMade: 3, opts: { attempts: 3 } },
    ]);
    dlq.getJob.mockResolvedValue(undefined);

    await monitor.reconcile();

    expect(dlq.getJob).toHaveBeenCalledWith('dlq__j1');
    expect(routeSpy).toHaveBeenCalledWith(
      src,
      dlq,
      expect.objectContaining({ jobId: 'j1' }),
      expect.anything(),
    );
  });

  it('dead-letters a job that failed for good before using up its retry budget', async () => {
    const { monitor } = build();
    const actual = await vi.importActual<typeof DeadLetterRouter>('./dead-letter-router');
    routeSpy.mockImplementationOnce(actual.routeFailedJobToDlq);
    const src = q('email-notification');
    const dlq = q('email-notification.dlq');
    src.getFailed.mockResolvedValue([{ id: 'j1', failedReason: 'bad payload' }]);
    src.getJob.mockResolvedValue({
      id: 'j1',
      name: 'auth-email',
      data: {},
      attemptsMade: 1,
      opts: { attempts: 3 },
      isFailed: async () => true,
    });

    await monitor.reconcile();

    expect(dlq.add).toHaveBeenCalledExactlyOnceWith(
      'auth-email',
      expect.objectContaining({ originalJobId: 'j1', attemptsMade: 1 }),
      expect.objectContaining({ jobId: 'dlq__j1' }),
    );
  });

  it('skips jobs already present in the DLQ without routing them again', async () => {
    const { monitor } = build();
    q('email-notification').getFailed.mockResolvedValue([{ id: 'j1', failedReason: 'boom' }]);
    q('email-notification.dlq').getJob.mockResolvedValue({ id: 'dlq__j1' });

    await monitor.reconcile();

    expect(routeSpy).not.toHaveBeenCalled();
  });

  it('pre-checks the whole batch concurrently and preserves each job’s failedReason', async () => {
    const { monitor } = build();
    const src = q('email-notification');
    const dlq = q('email-notification.dlq');
    src.getFailed.mockResolvedValue([
      { id: 'a', failedReason: 'first reason' },
      { id: 'b' },
      { id: undefined },
    ]);
    dlq.getJob.mockImplementation(async (id: string) =>
      id === 'dlq__a' ? { id: 'dlq__a' } : undefined,
    );

    await monitor.reconcile();

    expect(dlq.getJob).toHaveBeenCalledTimes(2);
    expect(routeSpy).toHaveBeenCalledExactlyOnceWith(
      src,
      dlq,
      expect.objectContaining({ jobId: 'b', failedReason: 'reconciled: missed failed event' }),
      expect.anything(),
    );
  });

  it('degrades to routing everything when the bulk pre-check throws', async () => {
    const { monitor } = build();
    const src = q('email-notification');
    src.getFailed.mockResolvedValue([{ id: 'j1', failedReason: 'boom' }]);
    q('email-notification.dlq').getJob.mockRejectedValue(new Error('redis busy'));

    await monitor.reconcile();

    expect(routeSpy).toHaveBeenCalledWith(
      src,
      q('email-notification.dlq'),
      expect.objectContaining({ jobId: 'j1' }),
      expect.anything(),
    );
  });

  it('drops only the DLQ entries whose job succeeded in a later run', async () => {
    const { monitor } = build();
    const entries = ['done', 'still-failed', 'evicted'].map((originalJobId) => ({
      data: { originalJobId },
      remove: vi.fn().mockResolvedValue(undefined),
    }));
    q('upload-verification.dlq').getJobs.mockResolvedValue(entries);
    q('upload-verification').getJob.mockImplementation(async (id: string) =>
      id === 'evicted' ? undefined : { id, isCompleted: async () => id === 'done' },
    );

    await monitor.reconcile();

    expect(entries.map((entry) => entry.remove.mock.calls.length)).toEqual([1, 0, 0]);
  });

  it('continues to the next queue when one source scan throws', async () => {
    const { monitor } = build();
    q('email-notification').getFailed.mockRejectedValue(new Error('redis down'));
    q('upload-verification').getFailed.mockResolvedValue([{ id: 'u1', failedReason: 'x' }]);
    q('upload-verification.dlq').getJob.mockResolvedValue(undefined);

    await monitor.reconcile();

    expect(routeSpy).toHaveBeenCalledWith(
      q('upload-verification'),
      q('upload-verification.dlq'),
      expect.objectContaining({ jobId: 'u1' }),
      expect.anything(),
    );
  });
});
