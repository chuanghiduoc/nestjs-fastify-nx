import { z } from 'zod';

// For code paths that run before ConfigService is available (Sentry init, Fastify adapter, cron literals).
export function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const normalized = raw.trim();
  if (!z.regexes.integer.test(normalized)) return fallback;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

// Falls back when value ≤ 0 — use a separate bool flag to intentionally disable a feature.
export function positiveIntEnv(name: string, fallback: number): number {
  const parsed = intEnv(name, fallback);
  return parsed > 0 ? parsed : fallback;
}

// Only the literal `true` enables — anything else is off, so a typo fails safe.
export function boolEnv(name: string): boolean {
  return process.env[name]?.trim().toLowerCase() === 'true';
}

export function stringEnv(name: string, fallback: string): string {
  return process.env[name]?.trim() || fallback;
}

// `KEY=` in a .env file arrives as `""`, not `undefined`, so a zod `.optional()` would still run
// `.min(1)` on the empty string and fail — and `.default()` would never apply. Stripping empties
// first lets optional fields fall back to their defaults and keeps required fields failing loudly.
// Shared by every per-app env validator so the three schemas cannot drift on this preprocessing.
export function stripEmptyEnvStrings(config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    out[key] = typeof value === 'string' && value.trim() === '' ? undefined : value;
  }
  return out;
}
