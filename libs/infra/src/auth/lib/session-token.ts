import { createAuthEndpoint } from 'better-auth/api';
import { bearer } from 'better-auth/plugins';
import type { BetterAuthInstance } from './better-auth.config';

type AuthContext = Awaited<BetterAuthInstance['$context']>;

interface SessionTokenAuth {
  readonly $context: Promise<Pick<AuthContext, 'secret' | 'authCookies'>>;
}

export const sessionBearer = bearer({ requireSignature: true });

const readSignedSessionCookie = createAuthEndpoint({ method: 'GET' }, (ctx) =>
  ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret),
);

export async function readSessionToken(
  auth: SessionTokenAuth,
  headers: Headers,
): Promise<string | undefined> {
  const context = (await auth.$context) as AuthContext;
  const request = { context, headers };
  const [bearerToCookie] = sessionBearer.hooks.before;
  const accepted = await bearerToCookie?.handler(request);
  const token = await readSignedSessionCookie({
    ...request,
    headers: accepted?.context.headers ?? headers,
  });
  return token || undefined;
}
