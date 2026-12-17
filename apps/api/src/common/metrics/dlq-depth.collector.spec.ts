import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Queue } from 'bullmq';
import { DlqDepthCollector } from './dlq-depth.collector';
import type { MetricsService } from './metrics.service';
import type { MetricsLeaderService } from './metrics-leader.service';

type LeaderStub = MetricsLeaderService & { lostHandlers: Array<() => void> };

function makeLeader(isLeader: boolean): LeaderStub {
  const lostHandlers: Array<() => void> = [];
  return {
    isLeader: vi.fn(() => isLeader),
    onLeadershipLost: (handler: () => void) => lostHandlers.push(handler),
    lostHandlers,
  } as unknown as LeaderStub;
}

function makeQueue(name: string, counts: Record<string, number>): Queue {
  return { name, getJobCounts: vi.fn().mockResolvedValue(counts) } as unknown as Queue;
}

describe('DlqDepthCollector', () => {
  let emailDlq: Queue;
  let uploadDlq: Queue;
  let set: ReturnType<typeof vi.fn>;
  let metrics: MetricsService;

  beforeEach(() => {
    emailDlq = makeQueue('email-notification.dlq', { waiting: 3, failed: 1 });
    uploadDlq = makeQueue('upload-verification.dlq', { waiting: 0, failed: 0 });
    set = vi.fn();
    metrics = {
      bullmqDlqDepth: { labels: vi.fn().mockReturnValue({ set }), reset: vi.fn() },
    } as unknown as MetricsService;
  });

  it('exports waiting plus failed jobs of every dead-letter queue', async () => {
    await new DlqDepthCollector(emailDlq, uploadDlq, metrics, makeLeader(true)).collect();

    expect(metrics.bullmqDlqDepth.labels).toHaveBeenCalledWith('email-notification.dlq');
    expect(metrics.bullmqDlqDepth.labels).toHaveBeenCalledWith('upload-verification.dlq');
    expect(set.mock.calls).toEqual([[4], [0]]);
  });

  it('reads nothing on a replica that does not hold the collector lease', async () => {
    await new DlqDepthCollector(emailDlq, uploadDlq, metrics, makeLeader(false)).collect();

    expect(emailDlq.getJobCounts).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('keeps reading the next dead-letter queue when one count fails', async () => {
    vi.mocked(emailDlq.getJobCounts).mockRejectedValueOnce(new Error('connection reset'));

    await new DlqDepthCollector(emailDlq, uploadDlq, metrics, makeLeader(true)).collect();

    expect(metrics.bullmqDlqDepth.labels).toHaveBeenCalledWith('upload-verification.dlq');
    expect(set).toHaveBeenCalledWith(0);
  });

  it('clears every series when this replica loses the collector lease', () => {
    const leader = makeLeader(true);
    new DlqDepthCollector(emailDlq, uploadDlq, metrics, leader).onModuleInit();

    for (const handler of leader.lostHandlers) handler();

    expect(metrics.bullmqDlqDepth.reset).toHaveBeenCalledOnce();
  });
});
