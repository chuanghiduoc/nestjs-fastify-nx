import { describe, expect, it, vi } from 'vitest';
import { runBatchedPurge } from './batched-purge';

function setup(...removed: (number | Error)[]) {
  const logger = { log: vi.fn(), warn: vi.fn() };
  const purgeBatch = vi.fn<(batchSize: number) => Promise<number>>();
  for (const step of removed) {
    if (step instanceof Error) purgeBatch.mockRejectedValueOnce(step);
    else purgeBatch.mockResolvedValueOnce(step);
  }
  const run = () =>
    runBatchedPurge({ label: 'Test purge', logger, batchSize: 500, maxBatches: 3, purgeBatch });
  return { logger, purgeBatch, run };
}

describe('runBatchedPurge', () => {
  it('repeats the batch until nothing is left and reports the total', async () => {
    const { logger, purgeBatch, run } = setup(500, 20, 0);

    await expect(run()).resolves.toBe(520);

    expect(purgeBatch.mock.calls).toEqual([[500], [500], [500]]);
    expect(logger.log).toHaveBeenCalledWith('Test purge complete: 520 row(s) deleted');
  });

  it('warns instead of reporting completion when it stops at the batch limit', async () => {
    const { logger, purgeBatch, run } = setup(500, 500, 500, 500);

    await expect(run()).resolves.toBe(1_500);

    expect(purgeBatch).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalledWith(
      { purged: 1_500, maxBatches: 3 },
      'Test purge reached its batch limit; rows may remain',
    );
    expect(logger.log).not.toHaveBeenCalled();
  });

  it('reports completion when the last allowed batch is not full', async () => {
    const { logger, run } = setup(500, 500, 20);

    await expect(run()).resolves.toBe(1_020);

    expect(logger.log).toHaveBeenCalledWith('Test purge complete: 1020 row(s) deleted');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('reports the partial progress and rethrows the original failure', async () => {
    const failure = new Error('connection lost');
    const { logger, run } = setup(500, failure);

    await expect(run()).rejects.toBe(failure);

    expect(logger.warn).toHaveBeenCalledWith({ purged: 500 }, 'Test purge stopped early');
    expect(logger.log).not.toHaveBeenCalled();
  });
});
