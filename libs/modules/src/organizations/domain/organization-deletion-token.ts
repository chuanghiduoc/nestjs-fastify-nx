import { createHash, randomBytes } from 'node:crypto';

export const DELETION_TOKEN_VALID_HOURS = 24;
const TOKEN_BYTES = 32;
const HOUR_MS = 60 * 60 * 1000;

export interface IssuedDeletionToken {
  readonly raw: string;
  readonly hash: string;
  readonly expiresAt: Date;
}

export function hashDeletionToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function issueDeletionToken(now: Date): IssuedDeletionToken {
  const raw = randomBytes(TOKEN_BYTES).toString('base64url');
  return {
    raw,
    hash: hashDeletionToken(raw),
    expiresAt: new Date(now.getTime() + DELETION_TOKEN_VALID_HOURS * HOUR_MS),
  };
}
