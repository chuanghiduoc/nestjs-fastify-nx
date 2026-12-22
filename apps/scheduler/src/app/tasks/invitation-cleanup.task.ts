import { Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Cron } from '@nestjs/schedule';
import { PurgeExpiredInvitationsCommand } from '@nestjs-fastify-nx/modules/organizations';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class InvitationCleanupTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly commands: CommandBus,
  ) {}

  @Cron('10 4 * * *', { name: 'invitation-purge', timeZone: 'UTC' })
  async purgeExpiredInvitations(): Promise<void> {
    await this.jobs.run('Invitation purge', () =>
      this.commands.execute(new PurgeExpiredInvitationsCommand()),
    );
  }
}
