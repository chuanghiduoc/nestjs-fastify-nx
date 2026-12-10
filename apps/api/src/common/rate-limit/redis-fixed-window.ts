import type { Redis } from 'ioredis';

// Fixed-window counter of the credential-stuffing limiter (auth-http/auth-rate-limits.ts). INCR the key, then PEXPIRE
// only on the FIRST hit so a burst cannot keep pushing the window deadline out; return the
// post-increment count and the remaining TTL.
export const FIXED_WINDOW_INCR_SCRIPT = `
local count = redis.call('incr', KEYS[1])
if count == 1 then redis.call('pexpire', KEYS[1], ARGV[1]) end
return {count, redis.call('pttl', KEYS[1])}`;

export interface FixedWindowState {
  count: number;
  ttlMs: number;
}

// Throws on a malformed count reply rather than silently granting an unbounded budget — callers
// decide whether that store failure should fail open or closed.
export async function redisFixedWindowIncr(
  redis: Redis,
  key: string,
  windowMs: number,
): Promise<FixedWindowState> {
  const [countRaw, ttlRaw] = (await redis.eval(
    FIXED_WINDOW_INCR_SCRIPT,
    1,
    key,
    String(windowMs),
  )) as [number | string, number | string];

  const count = Number(countRaw);
  if (!Number.isFinite(count)) {
    throw new Error(`Unexpected fixed-window counter reply: ${String(countRaw)}`);
  }
  const ttlMs = Number(ttlRaw);
  return { count, ttlMs: Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : 0 };
}

export const FIXED_WINDOW_REFUND_SCRIPT = `
local ttl = redis.call('pttl', KEYS[1])
if ttl < 0 or ttl > tonumber(ARGV[1]) then return 0 end
if tonumber(redis.call('get', KEYS[1])) <= 0 then return 0 end
return redis.call('decr', KEYS[1])`;

export async function redisFixedWindowRefund(
  redis: Redis,
  key: string,
  charged: FixedWindowState,
): Promise<void> {
  await redis.eval(FIXED_WINDOW_REFUND_SCRIPT, 1, key, String(charged.ttlMs));
}

export const FIXED_WINDOW_ADMIT_SCRIPT = `
local count = tonumber(redis.call('get', KEYS[1]) or '0')
if count >= tonumber(ARGV[2]) then return {1, redis.call('pttl', KEYS[1])} end
if ARGV[3] == '1' and redis.call('incr', KEYS[1]) == 1 then
  redis.call('pexpire', KEYS[1], ARGV[1])
end
return {0, redis.call('pttl', KEYS[1])}`;

export interface FixedWindowBudget {
  windowMs: number;
  max: number;
}

export interface FixedWindowAdmission {
  blocked: boolean;
  ttlMs: number;
}

export async function redisFixedWindowAdmit(
  redis: Redis,
  key: string,
  budget: FixedWindowBudget,
  charge: boolean,
): Promise<FixedWindowAdmission> {
  const [blockedRaw, ttlRaw] = (await redis.eval(
    FIXED_WINDOW_ADMIT_SCRIPT,
    1,
    key,
    String(budget.windowMs),
    String(budget.max),
    charge ? '1' : '0',
  )) as [number | string, number | string];

  const blocked = Number(blockedRaw);
  if (blocked !== 0 && blocked !== 1) {
    throw new Error(`Unexpected fixed-window admission reply: ${String(blockedRaw)}`);
  }
  const ttlMs = Number(ttlRaw);
  return { blocked: blocked === 1, ttlMs: Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : 0 };
}
