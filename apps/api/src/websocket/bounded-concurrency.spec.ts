import { describe, expect, it } from 'vitest';
import { BoundedConcurrencyLimiter } from './bounded-concurrency';

describe('BoundedConcurrencyLimiter', () => {
  it('never runs more than maxConcurrent tasks at once', async () => {
    const limiter = new BoundedConcurrencyLimiter(2);
    let active = 0;
    let peak = 0;

    const task = async (): Promise<void> => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
    };

    await Promise.all(Array.from({ length: 10 }, () => limiter.run(task)));

    expect(peak).toBeLessThanOrEqual(2);
  });

  it('runs every queued task exactly once, including after an earlier task rejects', async () => {
    const limiter = new BoundedConcurrencyLimiter(1);
    const completed: number[] = [];

    const tasks = [0, 1, 2, 3].map((i) =>
      limiter
        .run(async () => {
          if (i === 1) throw new Error('task failed');
          completed.push(i);
        })
        .catch(() => undefined),
    );

    await Promise.all(tasks);

    expect(completed).toEqual([0, 2, 3]);
  });

  it('rejects a non-positive concurrency limit', () => {
    expect(() => new BoundedConcurrencyLimiter(0)).toThrow();
  });
});
