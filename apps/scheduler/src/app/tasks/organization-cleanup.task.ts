import { Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Cron } from '@nestjs/schedule';
import { PurgeMemberlessOrganizationsCommand } from '@nestjs-fastify-nx/modules/organizations';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class OrganizationCleanupTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly commands: CommandBus,
  ) {}

  @Cron('20 2 * * *', { name: 'memberless-organization-purge', timeZone: 'UTC' })
  async purgeMemberlessOrganizations(): Promise<void> {
    await this.jobs.run('Memberless-organization purge', () =>
      this.commands.execute(new PurgeMemberlessOrganizationsCommand()),
    );
  }
}
