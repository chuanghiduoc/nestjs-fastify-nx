import { createHash } from 'node:crypto';
import { APIError } from 'better-auth/api';
import type { createAuthMiddleware } from 'better-auth/api';
import { verifyJWT } from 'better-auth/crypto';
import { isUniqueViolation } from '@nestjs-fastify-nx/infra/database';

export const VERIFY_EMAIL_PATH = '/verify-email';
const CONFIRMATION_OF_CURRENT_ADDRESS = 'change-email-confirmation';
export const USED_EMAIL_CHANGE_LINK = 'used-email-change-link';

type AuthRequestContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

interface EmailLinkClaims {
  readonly email?: unknown;
  readonly updateTo?: unknown;
  readonly userId?: unknown;
  readonly requestType?: unknown;
  readonly exp: number;
}

interface LinkOpener {
  readonly id: string;
  readonly email: string;
}

function signedPartOf(token: string): string {
  return token.slice(0, token.lastIndexOf('.'));
}

function belongsTo({ userId, email }: EmailLinkClaims, opener: LinkOpener): boolean {
  if (userId !== undefined) return userId === opener.id;
  return typeof email === 'string' && email.toLowerCase() === opener.email.toLowerCase();
}

export function signInFirst(): APIError {
  return new APIError('UNAUTHORIZED', {
    code: 'UNAUTHORIZED',
    message: 'Sign in to the account of this link first',
  });
}

function requireOwner(claims: EmailLinkClaims, opener: LinkOpener | undefined): void {
  if (!opener) throw signInFirst();
  if (belongsTo(claims, opener)) return;
  throw new APIError('UNAUTHORIZED', {
    code: 'INVALID_USER',
    message: 'The link belongs to a different account',
  });
}

export async function admitEmailLink(
  ctx: AuthRequestContext,
  opener: LinkOpener | undefined,
): Promise<void> {
  if (ctx.path !== VERIFY_EMAIL_PATH || typeof ctx.query?.['token'] !== 'string') return;
  const token = ctx.query['token'];
  const claims = await verifyJWT<EmailLinkClaims>(token, ctx.context.secret);
  if (!claims) return;
  if (!claims.updateTo) return requireOwner(claims, opener);
  if (claims.userId === undefined) return;
  if (claims.requestType !== CONFIRMATION_OF_CURRENT_ADDRESS) requireOwner(claims, opener);
  else if (opener && opener.id !== claims.userId) return;
  await claimEmailChangeLink(ctx, token, claims.exp);
}

async function claimEmailChangeLink(
  ctx: AuthRequestContext,
  token: string,
  expiresAtSeconds: number,
): Promise<void> {
  try {
    await ctx.context.internalAdapter.createVerificationValue({
      identifier: createHash('sha256').update(signedPartOf(token)).digest('hex'),
      value: USED_EMAIL_CHANGE_LINK,
      expiresAt: new Date(expiresAtSeconds * 1000),
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    throw new APIError('UNAUTHORIZED', {
      code: 'INVALID_TOKEN',
      message: 'The link was already used',
    });
  }
}
