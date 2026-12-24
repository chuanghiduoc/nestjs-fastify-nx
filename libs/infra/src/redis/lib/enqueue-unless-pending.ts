import type { Job, JobsOptions } from 'bullmq';

export type FinishedJobState = 'completed' | 'failed';

export interface UniqueJob<TData extends object> {
  readonly name: string;
  readonly data: TData;
  readonly options: JobsOptions & { readonly jobId: string };
  readonly rerunAfter: readonly FinishedJobState[];
}

export interface UniqueJobQueue<TData extends object> {
  getJob(jobId: string): Promise<Job<TData> | undefined>;
  add(name: string, data: TData, options: JobsOptions): Promise<unknown>;
}

export async function enqueueUnlessPending<TData extends object>(
  queue: UniqueJobQueue<TData>,
  job: UniqueJob<TData>,
): Promise<void> {
  const existing = await queue.getJob(job.options.jobId);
  if (existing && (await keepsExisting(existing, job))) return;
  await queue.add(job.name, job.data, job.options);
}

async function keepsExisting<TData extends object>(
  existing: Job<TData>,
  { data, rerunAfter }: UniqueJob<TData>,
): Promise<boolean> {
  const state = await existing.getState();
  const finished = rerunAfter.find((candidate) => candidate === state);
  if (!finished) return state !== 'unknown';

  try {
    await existing.updateData(data);
    await existing.retry(finished, { resetAttemptsMade: true });
    return true;
  } catch (error) {
    const current = await existing.getState();
    if (current === finished) throw error;
    return current !== 'unknown';
  }
}
