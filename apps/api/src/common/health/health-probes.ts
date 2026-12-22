import { Injectable } from '@nestjs/common';
import type { HealthIndicatorFunction } from '@nestjs/terminus';
import { PrismaReplicationLagHealthIndicator } from '@nestjs-fastify-nx/infra/database';
import { BullMqHealthIndicator } from './bullmq-health.indicator';
import { PgBouncerHealthIndicator } from './pgbouncer-health.indicator';
import { PrismaHealthIndicator } from './prisma-health.indicator';
import { RedisCacheHealthIndicator, RedisQueueHealthIndicator } from './redis.health';

@Injectable()
export class CoreHealthProbes {
  constructor(
    private readonly database: PrismaHealthIndicator,
    private readonly redisCache: RedisCacheHealthIndicator,
    private readonly redisQueue: RedisQueueHealthIndicator,
  ) {}

  all(): HealthIndicatorFunction[] {
    return [
      () => this.database.isHealthy('database'),
      () => this.redisCache.isHealthy('redis_cache'),
      () => this.redisQueue.isHealthy('redis_queue'),
    ];
  }
}

@Injectable()
export class DeepHealthProbes {
  constructor(
    private readonly bullmq: BullMqHealthIndicator,
    private readonly pgbouncer: PgBouncerHealthIndicator,
    private readonly replicationLag: PrismaReplicationLagHealthIndicator,
  ) {}

  all(): HealthIndicatorFunction[] {
    return [
      () => this.bullmq.isHealthy('bullmq'),
      () => this.pgbouncer.isHealthy('pgbouncer'),
      () => this.replicationLag.isHealthy('replication_lag'),
    ];
  }
}
