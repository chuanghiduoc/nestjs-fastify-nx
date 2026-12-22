import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { positiveIntEnv } from '@nestjs-fastify-nx/shared';
import {
  INACTIVE_USER_REPOSITORY,
  type InactiveUserRepositoryPort,
} from '../../domain/ports/inactive-user-repository.port';

const MS_PER_DAY = 86_400_000;

export interface PurgeInactiveUsersResult {
  readonly purged: number;
  readonly retained: number;
}

export class PurgeInactiveUsersCommand extends Command<PurgeInactiveUsersResult> {}

@CommandHandler(PurgeInactiveUsersCommand)
export class PurgeInactiveUsersHandler implements ICommandHandler<
  PurgeInactiveUsersCommand,
  PurgeInactiveUsersResult
> {
  private readonly logger = new Logger(PurgeInactiveUsersHandler.name);

  constructor(
    @Inject(INACTIVE_USER_REPOSITORY) private readonly users: InactiveUserRepositoryPort,
  ) {}

  async execute(): Promise<PurgeInactiveUsersResult> {
    const retentionMs = positiveIntEnv('INACTIVE_USER_RETENTION_DAYS', 90) * MS_PER_DAY;
    const limit = positiveIntEnv('USER_PURGE_BATCH_SIZE', 500);
    const maxBatches = positiveIntEnv('USER_PURGE_MAX_BATCHES', 200);
    const changedBefore = new Date(Date.now() - retentionMs);

    let purged = 0;
    let retained = 0;
    let afterId: string | undefined;
    try {
      for (let batch = 0; batch < maxBatches; batch++) {
        const ids = await this.users.findInactiveIds({ changedBefore, afterId, limit });
        const removed = await this.purge(ids, changedBefore);
        purged += removed;
        retained += ids.length - removed;
        if (ids.length < limit) break;
        afterId = ids.at(-1);
      }
    } catch (err) {
      this.logger.warn({ purged }, 'Inactive-user purge stopped early');
      throw err;
    }

    this.report({ purged, retained }, changedBefore);
    return { purged, retained };
  }

  private async purge(ids: readonly string[], changedBefore: Date): Promise<number> {
    if (ids.length === 0) return 0;
    const batch = await this.users.deleteInactive(ids, changedBefore);
    if (batch.outcome === 'deleted') return batch.count;

    let purged = 0;
    for (const id of ids) {
      const single = await this.users.deleteInactive([id], changedBefore);
      if (single.outcome === 'deleted') purged += single.count;
    }
    return purged;
  }

  private report({ purged, retained }: PurgeInactiveUsersResult, changedBefore: Date): void {
    this.logger.log(
      `Purged ${purged} inactive user(s) whose status changed before ${changedBefore.toISOString()}`,
    );
    if (retained === 0) return;
    this.logger.warn(
      { retained },
      'Kept inactive user(s) that changed status meanwhile or are the only owner of an organization with other members',
    );
  }
}
