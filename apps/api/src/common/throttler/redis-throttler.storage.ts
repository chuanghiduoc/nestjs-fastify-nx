import type { ThrottlerStorage } from '@nestjs/throttler';
import type Redis from 'ioredis';

export const THROTTLER_INCREMENT_SCRIPT = `
local blockTtl = redis.call('pttl', KEYS[2])
if blockTtl > 0 then
  return {tonumber(ARGV[2]) + 1, blockTtl, 1, blockTtl}
end
local hits = redis.call('incr', KEYS[1])
local hitTtl = redis.call('pttl', KEYS[1])
if hitTtl < 0 then
  redis.call('pexpire', KEYS[1], ARGV[1])
  hitTtl = tonumber(ARGV[1])
end
if hits <= tonumber(ARGV[2]) then
  return {hits, hitTtl, 0, 0}
end
local blockDuration = tonumber(ARGV[3])
if blockDuration <= 0 then
  return {hits, hitTtl, 1, hitTtl}
end
redis.call('set', KEYS[2], 1, 'PX', blockDuration)
if blockDuration < hitTtl then
  return {hits, hitTtl, 1, blockDuration}
end
redis.call('del', KEYS[1])
return {hits, blockDuration, 1, blockDuration}`;

type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

const MILLISECONDS_PER_SECOND = 1000;
const BLOCKED_FLAG = 1;
const INCREMENT_REPLY_LENGTH = 4;
const INTEGER_REPLY = /^-?\d+$/;

type IncrementReply = readonly [
  totalHits: number,
  timeToExpireMs: number,
  blocked: number,
  timeToBlockExpireMs: number,
];

function toInteger(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && INTEGER_REPLY.test(value)) return Number(value);
  return undefined;
}

function parseIncrementReply(reply: unknown): IncrementReply {
  const values = Array.isArray(reply) ? reply.map(toInteger) : [];
  if (values.length !== INCREMENT_REPLY_LENGTH || values.includes(undefined)) {
    throw new TypeError(`Unexpected throttler storage reply: ${JSON.stringify(reply)}`);
  }
  const [totalHits, timeToExpireMs, blocked, timeToBlockExpireMs] = values as number[];
  return [totalHits, timeToExpireMs, blocked, timeToBlockExpireMs];
}

const toSeconds = (milliseconds: number): number =>
  Math.ceil(Math.max(0, milliseconds) / MILLISECONDS_PER_SECOND);

const toWholeMilliseconds = (milliseconds: number): number => Math.ceil(milliseconds);

export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly redis: Redis) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const scope = `{${key}:${throttlerName}}`;
    const reply: unknown = await this.redis.eval(
      THROTTLER_INCREMENT_SCRIPT,
      2,
      `${scope}:hits`,
      `${scope}:blocked`,
      toWholeMilliseconds(ttl),
      limit,
      toWholeMilliseconds(blockDuration),
    );
    const [totalHits, timeToExpireMs, blocked, timeToBlockExpireMs] = parseIncrementReply(reply);
    return {
      totalHits,
      timeToExpire: toSeconds(timeToExpireMs),
      isBlocked: blocked === BLOCKED_FLAG,
      timeToBlockExpire: toSeconds(timeToBlockExpireMs),
    };
  }
}
