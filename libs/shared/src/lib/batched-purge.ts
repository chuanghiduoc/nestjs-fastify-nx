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
  let lastRemoved = batchSize;
  try {
    for (let batch = 0; batch < maxBatches && lastRemoved > 0; batch++) {
      lastRemoved = await purgeBatch(batchSize);
      purged += lastRemoved;
    }
  } catch (err) {
    logger.warn({ purged }, `${label} stopped early`);
    throw err;
  }
  if (lastRemoved >= batchSize) {
    logger.warn({ purged, maxBatches }, `${label} reached its batch limit; rows may remain`);
    return purged;
  }
  logger.log(`${label} complete: ${purged} row(s) deleted`);
  return purged;
}
