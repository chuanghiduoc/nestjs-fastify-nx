import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { safeErrorSummary } from '@nestjs-fastify-nx/shared';

export const LEASE_TTL_MS = 30_000;
export const LEASE_RENEW_INTERVAL_MS = 10_000;

const ACQUIRE_SCRIPT = `
local holder = redis.call('get', KEYS[1])
if not holder or holder == ARGV[1] then
  redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
return 0`;

// Extend only while we still own the lease — a stalled holder must never steal it back from a
// successor that already acquired it.
const RENEW_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
end
return 0`;

// Release only our own lease on shutdown — never delete a lease a successor now holds.
const RELEASE_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0`;

export interface RedisLeaderLeaseOptions {
  readonly redis: Redis;
  readonly key: string;
  // Called on every true → false transition (renew lost, acquire failed, Redis error, shutdown).
  // Holders of global state — Prometheus gauges above all — must clear it here: a replica that stops
  // being the single writer keeps exporting its last value forever otherwise, so a scrape of the old
  // and new leader together reports the metric twice.
  readonly onLeadershipLost?: () => void;
  readonly onError?: (message: string) => void;
}

/**
 * Single-writer lease over one Redis key, shared by every "exactly one replica should do this"
 * concern (Prometheus collector leader, scheduler cron leader).
 *
 * Best-effort, NOT a correctness-critical lock. A brief split-brain during failover is acceptable
 * for the workloads that use it, so a single Redis with compare-and-extend is sufficient — no
 * Redlock quorum. Callers that need mutual exclusion for correctness must not use this.
 *
 * The owner drives the ticking (`start`/`stop`) so it can bind the lifecycle to its own Nest hooks.
 */
export class RedisLeaderLease {
  private readonly token = randomUUID();
  private readonly inFlightTicks = new Set<Promise<void>>();
  private tickInFlight = false;
  private timer?: NodeJS.Timeout;
  private leader = false;
  private leaseDeadline = 0;
  private stopped = false;
  private readonly onConnectionReady = (): void => void this.tick();

  constructor(private readonly options: RedisLeaderLeaseOptions) {}

  isLeader(): boolean {
    return this.leader && performance.now() < this.leaseDeadline;
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.options.redis.on('ready', this.onConnectionReady);
    if (this.options.redis.status === 'ready') await this.tick();
    this.timer = setInterval(() => void this.tick(), LEASE_RENEW_INTERVAL_MS);
    // Never keep the event loop alive just for the renew timer.
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.options.redis.off('ready', this.onConnectionReady);
    await Promise.allSettled([...this.inFlightTicks]);
    try {
      if (this.leader) await this.release();
    } catch (err) {
      // The lease self-expires via TTL — a failed release costs at most LEASE_TTL_MS of downtime
      // before a successor can take over.
      this.options.onError?.(`leader lease release failed: ${safeErrorSummary(err)}`);
    } finally {
      this.loseLeadership();
    }
  }

  async tick(): Promise<void> {
    if (this.stopped || this.tickInFlight) return;
    this.tickInFlight = true;
    const run = this.runTick();
    this.inFlightTicks.add(run);
    try {
      await run;
    } finally {
      this.inFlightTicks.delete(run);
      this.tickInFlight = false;
    }
  }

  private async runTick(): Promise<void> {
    const requestedAt = performance.now();
    try {
      if (this.leader) {
        const renewed = await this.claim(RENEW_SCRIPT);
        if (this.stopped) return;
        if (renewed) {
          this.leaseDeadline = requestedAt + LEASE_TTL_MS;
          return;
        }
        this.loseLeadership();
      }

      const acquireRequestedAt = performance.now();
      const acquired = await this.claim(ACQUIRE_SCRIPT);
      if (this.stopped) {
        if (acquired) await this.release();
        return;
      }
      this.leaseDeadline = acquireRequestedAt + LEASE_TTL_MS;
      if (acquired) this.leader = true;
      else this.loseLeadership();
    } catch (err) {
      // Fail closed: drop leadership so a healthy replica takes over and we never double-write
      // while Redis is flaky. A gap during an outage beats an N× overcount.
      this.loseLeadership();
      this.options.onError?.(`leader election tick failed: ${safeErrorSummary(err)}`);
    }
  }

  private async claim(script: string): Promise<boolean> {
    const { redis, key } = this.options;
    return (await redis.eval(script, 1, key, this.token, String(LEASE_TTL_MS))) === 1;
  }

  private async release(): Promise<void> {
    await this.options.redis.eval(RELEASE_SCRIPT, 1, this.options.key, this.token);
  }

  private loseLeadership(): void {
    if (!this.leader) return;
    this.leader = false;
    try {
      this.options.onLeadershipLost?.();
    } catch (err) {
      // A misbehaving cleanup callback must not abort the election loop.
      this.options.onError?.(`leadership-lost handler threw: ${safeErrorSummary(err)}`);
    }
  }
}
