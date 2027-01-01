import type { I18nService } from 'nestjs-i18n';
import type { PrismaClient } from '@nestjs-fastify-nx/infra/database';
import type { AuthMailDispatcher } from '../lib/transactional-emails';
import type { OrganizationPolicy } from '../lib/auth-policies';
import { createBetterAuth, type BetterAuthInstance } from '../lib/better-auth.config';

export const AUTH_TEST_ORIGIN = 'http://localhost:3000';
export const AUTH_TEST_PASSWORD = 'password1234';
const accept = () => Promise.resolve();

export const permissiveOrganizationPolicy: OrganizationPolicy = {
  assertCanRead: accept,
  assertCanInvite: accept,
  assertCanChangeMemberRole: accept,
  assertCanRemoveMember: accept,
  assertCanCreateRole: accept,
  assertCanUpdateRole: accept,
  assertCanRetireRole: accept,
  assertCanAcceptInvitation: accept,
  serializeMemberRemoval: accept,
  assertCanDeleteAccount: accept,
  releaseMemberships: accept,
  refusalOf: () => undefined,
};

export interface SignedInAccount {
  readonly userId: string;
  readonly cookie: string;
}

export interface AuthTestInstance {
  readonly auth: BetterAuthInstance;
  signUp(email: string): Promise<SignedInAccount>;
  signIn(email: string): Promise<SignedInAccount>;
}

export function authTestHeaders(origin = AUTH_TEST_ORIGIN, cookie?: string): Headers {
  return new Headers({ origin, ...(cookie ? { cookie } : {}) });
}

export function createAuthTestInstance(
  db: PrismaClient,
  home: { readonly id: string },
  mail: AuthMailDispatcher,
  i18n: I18nService = {} as I18nService,
): AuthTestInstance {
  const auth: BetterAuthInstance = createBetterAuth(db, mail, i18n, {
    session: { resolveOrganizationId: () => Promise.resolve(home.id) },
    organization: () => permissiveOrganizationPolicy,
  });

  async function signedInAccount(
    endpoint: 'signUpEmail' | 'signInEmail',
    email: string,
  ): Promise<SignedInAccount> {
    const credentials = { email, password: AUTH_TEST_PASSWORD };
    const { headers, response } =
      endpoint === 'signUpEmail'
        ? await auth.api.signUpEmail({
            body: { ...credentials, name: 'Account' },
            returnHeaders: true,
          })
        : await auth.api.signInEmail({ body: credentials, returnHeaders: true });
    return { userId: response.user.id, cookie: cookieOf(headers) };
  }

  return {
    auth,
    signUp: (email) => signedInAccount('signUpEmail', email),
    signIn: (email) => signedInAccount('signInEmail', email),
  };
}

function cookieOf(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0])
    .join('; ');
}
