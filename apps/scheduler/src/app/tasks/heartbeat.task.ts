import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DatabaseHeartbeatService } from '@nestjs-fastify-nx/infra/database';

@Injectable()
export class HeartbeatTask {
  constructor(private readonly database: DatabaseHeartbeatService) {}

  // Not leader-gated: each replica has its own Prisma pool, so a follower's connectivity has to be
  // checked on that follower — gating it would leave a degraded follower undetected until promoted.
  @Cron(CronExpression.EVERY_MINUTE, { timeZone: 'UTC' })
  async ping(): Promise<void> {
    await this.database.ping();
  }
}
