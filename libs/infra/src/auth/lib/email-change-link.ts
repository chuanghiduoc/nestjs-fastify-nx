import { createHash } from 'node:crypto';
import { APIError } from 'better-auth/api';
import type { createAuthMiddleware } from 'better-auth/api';
import { verifyJWT } from 'better-auth/crypto';
import { Prisma } from '@nestjs-fastify-nx/infra/database';

const VERIFY_EMAIL_PATH = '/verify-email';
export const USED_EMAIL_CHANGE_LINK = 'used-email-change-link';

type AuthRequestContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

interface EmailChangeLinkClaims {
  readonly updateTo?: unknown;
  readonly userId?: unknown;
  readonly exp: number;
}

function signedPartOf(token: string): string {
  return token.slice(0, token.lastIndexOf('.'));
}

export async function claimEmailChangeLink(
  ctx: AuthRequestContext,
  sessionUserId: string | undefined,
): Promise<void> {
  if (ctx.path !== VERIFY_EMAIL_PATH || typeof ctx.query?.['token'] !== 'string') return;
  const token = ctx.query['token'];
  const claims = await verifyJWT<EmailChangeLinkClaims>(token, ctx.context.secret);
  if (typeof claims?.updateTo !== 'string') return;
  if (sessionUserId !== undefined && sessionUserId !== claims.userId) return;
  try {
    await ctx.context.internalAdapter.createVerificationValue({
      identifier: createHash('sha256').update(signedPartOf(token)).digest('hex'),
      value: USED_EMAIL_CHANGE_LINK,
      expiresAt: new Date(claims.exp * 1000),
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    throw new APIError('UNAUTHORIZED', {
      code: 'INVALID_TOKEN',
      message: 'The link was already used',
    });
  }
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}
