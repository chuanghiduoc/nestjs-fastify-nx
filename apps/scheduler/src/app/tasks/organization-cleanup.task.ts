import { Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Cron } from '@nestjs/schedule';
import {
  ScheduleMemberlessDeletionsCommand,
  PurgeScheduledOrganizationsCommand,
} from '@nestjs-fastify-nx/modules/organizations';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class OrganizationCleanupTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly commands: CommandBus,
  ) {}

  @Cron('20 2 * * *', { name: 'memberless-organization-schedule', timeZone: 'UTC' })
  async scheduleMemberlessDeletions(): Promise<void> {
    await this.jobs.run('Memberless-organization deletion schedule', () =>
      this.commands.execute(new ScheduleMemberlessDeletionsCommand()),
    );
  }

  @Cron('40 2 * * *', { name: 'scheduled-organization-purge', timeZone: 'UTC' })
  async purgeScheduledOrganizations(): Promise<void> {
    await this.jobs.run('Scheduled-organization purge', () =>
      this.commands.execute(new PurgeScheduledOrganizationsCommand()),
    );
  }
}
