export interface PurgeLogger {
  log(message: string): void;
  warn(context: object, message: string): void;
}

export interface BatchedPurge {
  readonly label: string;
  readonly logger: PurgeLogger;
  readonly batchSize: number;
  readonly maxBatches: number;
  readonly purgeBatch: (batchSize: number) => Promise<number>;
}

export async function runBatchedPurge(purge: BatchedPurge): Promise<number> {
  const { label, logger, batchSize, maxBatches, purgeBatch } = purge;
  let purged = 0;
  try {
    for (let batch = 0; batch < maxBatches; batch++) {
      const removed = await purgeBatch(batchSize);
      if (removed === 0) break;
      purged += removed;
    }
  } catch (err) {
    logger.warn({ purged }, `${label} stopped early`);
    throw err;
  }
  logger.log(`${label} complete: ${purged} row(s) deleted`);
  return purged;
}
