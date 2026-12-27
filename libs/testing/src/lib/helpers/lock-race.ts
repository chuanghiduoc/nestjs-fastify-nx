import { setTimeout as sleep } from 'node:timers/promises';
import type { SqlRunner } from './sql-runner';

const LOCK_WAIT_TIMEOUT_MS = 4_000;
const POLL_INTERVAL_MS = 20;

async function countLockWaits(db: SqlRunner): Promise<number> {
  await db.query('SELECT pg_stat_clear_snapshot()');
  const { rows } = await db.query<{ waiting: number }>(`
    SELECT count(*)::int AS waiting
      FROM pg_stat_activity
     WHERE datname = current_database()
       AND wait_event_type = 'Lock'`);
  return rows[0]?.waiting ?? 0;
}

export async function untilLockWaits(db: SqlRunner, count: number): Promise<void> {
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  while ((await countLockWaits(db)) < count) {
    if (Date.now() > deadline) throw new Error(`no ${count} statements wait for a lock`);
    await sleep(POLL_INTERVAL_MS);
  }
}

export async function startBehindLock<R>(
  db: SqlRunner,
  run: () => Promise<R>,
): Promise<{ readonly outcome: Promise<R> }> {
  const outcome = run();
  const finishedEarly = outcome.then(
    () => {
      throw new Error('the operation finished and did not wait for the lock');
    },
    (error: unknown) => {
      throw error;
    },
  );
  await Promise.race([untilLockWaits(db, 1), finishedEarly]);
  finishedEarly.catch(() => undefined);
  return { outcome };
}
