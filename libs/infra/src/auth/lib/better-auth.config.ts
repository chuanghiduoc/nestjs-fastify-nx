import { Logger } from '@nestjs/common';
import { DomainException, type RequestContextStore } from '@nestjs-fastify-nx/core';
import * as Sentry from '@sentry/nestjs';
import { ClsServiceManager } from 'nestjs-cls';
import { BetterAuthError, betterAuth } from 'better-auth';
import type { BetterAuthOptions } from 'better-auth';
import {
  APIError,
  createAuthMiddleware,
  dispatchAuthEndpoint,
  getAuthoritativeSessionFromCtx,
  getSession,
  isAPIError,
} from 'better-auth/api';
import { prismaAdapter } from '@prisma/orm-better-auth';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { openAPI, organization, twoFactor } from 'better-auth/plugins';
import type { DatabaseQueries, PrismaClient } from '@nestjs-fastify-nx/infra/database';
import type { I18nService } from 'nestjs-i18n';
import { AuthEmails, EMAIL_VERIFICATION_EXPIRES_IN_HOURS } from './auth-emails';
import { TransactionalEmails, type AuthMailDispatcher } from './transactional-emails';
import { admitEmailLink, signInFirst, VERIFY_EMAIL_PATH } from './email-change-link';
import { recordPasswordReset } from './password-reset-owner';
import {
  removeAccessBeforeProof,
  removeUnprovenAccess,
  type AccountStore,
} from './unproven-access';
import { readSessionInOneQuery } from './session-lookup-adapter';
import { readMemberDates } from './member-date-adapter';
import type { BetterAuthPolicies, OrganizationPolicy } from './auth-policies';
import { SESSION_COOKIE_BASE, usesSecureCookies } from './session-cookie';
import { sessionBearer } from './session-token';
import { organizationAccessControl, organizationRoles } from './organization-access-control';
import { guardOrganizationRequest } from './organization-request-guard';
import { translateCustomRoles } from './organization-role-adapter';
import {
  createAuthMutationTransactions,
  hasDeletionToken,
  authMutation,
  commitDeletionProtocolOutcome,
} from './auth-mutation-transaction';
import { toApiError, toRefusalResponse, withApiErrors } from './policy-refusal';
import { requireVerifiedEmail } from './require-verified-email';
import { PLATFORM_ROLES, USER_STATUS } from '@nestjs-fastify-nx/shared';

const logger = new Logger('BetterAuth');

const NEST_LOG_METHOD = { debug: 'debug', info: 'log', warn: 'warn', error: 'error' } as const;

const INVALID_STATE_REPORT = 'Failed to parse state';
const INVALID_CALLBACK_REPORT = 'INVALID_CALLBACK_REQUEST';
const FIRST_SERVER_ERROR_STATUS = 500;

function isCausedByClient(message: unknown, err: Error): boolean {
  if (message === INVALID_CALLBACK_REPORT) return true;
  if (message === INVALID_STATE_REPORT) return err instanceof BetterAuthError;
  return isAPIError(err) && err.statusCode < FIRST_SERVER_ERROR_STATUS;
}

export function logBetterAuth(
  level: keyof typeof NEST_LOG_METHOD,
  message: unknown,
  ...details: unknown[]
): void {
  const err = [message, ...details].find((value) => value instanceof Error);
  const text = typeof message === 'string' && message ? message : 'Better Auth failure';
  logger[NEST_LOG_METHOD[level]]({ err }, text);
  if (level === 'error' && err && !isCausedByClient(message, err))
    Sentry.captureException(err, { tags: requestIdsOfContext() });
}

function requestIdsOfContext(): Record<string, string> {
  const context = ClsServiceManager.getClsService<RequestContextStore>()?.get();
  const ids: Record<string, string> = {};
  if (context?.requestId) ids['requestId'] = context.requestId;
  if (context?.correlationId) ids['correlationId'] = context.correlationId;
  return ids;
}

const INVITATION_EXPIRES_IN_SECONDS = 60 * 60 * 48;

const SESSION_OPTIONS = {
  expiresIn: 7 * 24 * 60 * 60,
  updateAge: 24 * 60 * 60,
  cookieCache: { enabled: false },
};

const ACCOUNT_OPTIONS = {
  // OAuth access/refresh/id tokens are credentials. Better Auth stores them as plaintext
  // unless encryption is explicitly enabled.
  encryptOAuthTokens: true,
  accountLinking: {
    enabled: true,
    // Better Auth already links matching accounts when the provider confirms the email.
    // Do not use trustedProviders here: it bypasses that provider verification signal.
  },
};

const withoutIdToken = <Account extends object>(account: Account) =>
  Promise.resolve({ data: { ...account, idToken: null } });

const DISABLED_AUTH_PATHS = [
  '/list-sessions',
  '/reference',
  '/open-api/generate-schema',
  '/organization/cancel-invitation',
  '/organization/delete',
  '/two-factor/send-otp',
  '/two-factor/verify-otp',
];
const VERIFIED_EMAIL_PATHS: ReadonlySet<string> = new Set([
  '/change-email',
  '/organization/invite-member',
  '/delete-user',
]);
const DELETE_USER_PATH = '/delete-user';

type SessionResolutionContext = Parameters<typeof getAuthoritativeSessionFromCtx>[0];

interface RequestSession {
  user: { id: string; email: string; emailVerified: boolean };
  session: { id: string; userId: string; activeOrganizationId?: string | null };
}

async function resolveRequestSession(
  ctx: SessionResolutionContext,
): Promise<RequestSession | null> {
  if (!ctx.headers?.has('authorization')) {
    const session = await getAuthoritativeSessionFromCtx(ctx);
    const cookie = ctx.headers?.get('cookie');
    if (session || !cookie?.includes(`${SESSION_COOKIE_BASE}=`)) return session;
  }
  const resolved = await dispatchAuthEndpoint(getSession(), {
    context: { ...ctx.context, session: null },
    headers: ctx.headers,
    query: { disableCookieCache: true, disableRefresh: true },
  }).catch(() => {
    throw toApiError(
      new DomainException({
        kind: 'unavailable',
        code: ERROR_CODES.SERVICE_UNAVAILABLE,
        title: 'The session could not be read',
        violations: [],
      }),
    );
  });
  return resolved as RequestSession | null;
}

type OAuthCredentials = { clientId: string; clientSecret: string };

// Returns a provider's OAuth pair only when BOTH id and secret are set, so a
// half-configured provider stays disabled rather than failing at request time.
function toOAuthPair(
  rawClientId: string | undefined,
  rawClientSecret: string | undefined,
): OAuthCredentials | undefined {
  const clientId = rawClientId?.trim();
  const clientSecret = rawClientSecret?.trim();
  if (!clientId || !clientSecret) return undefined;
  return { clientId, clientSecret };
}

// Enables only the social providers whose credentials are present. Each provider
// is opt-in via env — no env means the provider is simply absent from the config.
export function buildSocialProviders(): NonNullable<BetterAuthOptions['socialProviders']> {
  const providers: NonNullable<BetterAuthOptions['socialProviders']> = {};
  const google = toOAuthPair(process.env['GOOGLE_CLIENT_ID'], process.env['GOOGLE_CLIENT_SECRET']);
  if (google) providers.google = google;
  const github = toOAuthPair(process.env['GITHUB_CLIENT_ID'], process.env['GITHUB_CLIENT_SECRET']);
  if (github) providers.github = github;
  const facebook = toOAuthPair(
    process.env['FACEBOOK_CLIENT_ID'],
    process.env['FACEBOOK_CLIENT_SECRET'],
  );
  if (facebook) providers.facebook = facebook;
  return providers;
}

function readObjectProperty(input: unknown, key: string): unknown {
  if (typeof input !== 'object' || input === null) return undefined;
  return (input as Record<string, unknown>)[key];
}

interface AuthSettings {
  readonly appName: string | undefined;
  readonly secret: string | undefined;
  readonly baseURL: string | undefined;
  readonly trustedOrigins: string[];
  readonly socialProviders: ReturnType<typeof buildSocialProviders>;
}

function readAuthSettings(): AuthSettings {
  const secret = process.env['BETTER_AUTH_SECRET'];
  const trustedOrigins =
    process.env['CORS_ORIGINS']
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean) ?? [];

  if (!secret) {
    // Defence in depth — env.validation already rejects an unset secret in prod,
    // but throw here too so any bypass (overridden ConfigModule, tests) still fails loud.
    if (process.env['NODE_ENV'] === 'production') {
      throw new Error('BETTER_AUTH_SECRET must be set in production');
    }
    logger.warn('BETTER_AUTH_SECRET unset — sessions reset on every restart');
  }
  if (trustedOrigins.length === 0) {
    logger.warn('CORS_ORIGINS empty — cross-origin session cookies will be rejected');
  }

  const socialProviders = buildSocialProviders();
  const enabledProviders = Object.keys(socialProviders);
  if (enabledProviders.length > 0) {
    logger.log(`Social login enabled: ${enabledProviders.join(', ')}`);
  }

  return {
    appName: process.env['APP_NAME'],
    secret,
    baseURL: process.env['BETTER_AUTH_URL'],
    trustedOrigins,
    socialProviders,
  };
}

interface AuthRuntime {
  readonly mutation: ReturnType<typeof createAuthMutationTransactions>;
  readonly policies: BetterAuthPolicies;
  readonly organizationPolicy: OrganizationPolicy;
  readonly emails: AuthEmails;
  readonly authContext: () => Promise<AccountStore>;
}

async function assertActiveUser(database: DatabaseQueries, userId: string): Promise<void> {
  const user = await database.orm.public.User.whereUnique({ id: userId }).select('status').first();
  if (user?.status !== USER_STATUS.ACTIVE) {
    throw new APIError('FORBIDDEN', { message: 'Account is not active' });
  }
}

const INVITE_MEMBER_PATH = '/organization/invite-member';

interface PendingInvitation {
  readonly teamId?: string | null;
}

async function reissueInvitation(
  ctx: SessionResolutionContext,
  activeOrganizationId: string | null | undefined,
): Promise<void> {
  const body = ctx.body as Record<string, unknown> | undefined;
  if (ctx.path !== INVITE_MEMBER_PATH || !body) return;
  const resend = body['resend'] === true;
  delete body['resend'];
  if (!resend || body['teamId'] !== undefined) return;
  const email = body['email'];
  const organizationId = body['organizationId'] || activeOrganizationId;
  if (typeof email !== 'string' || typeof organizationId !== 'string') return;
  const [pending] = await ctx.context.adapter.findMany<PendingInvitation>({
    model: 'invitation',
    where: [
      { field: 'email', value: email.toLowerCase() },
      { field: 'organizationId', value: organizationId },
      { field: 'status', value: 'pending' },
      { field: 'expiresAt', value: new Date(), operator: 'gt' },
    ],
  });
  if (pending?.teamId) body['teamId'] = pending.teamId;
}

function requestPolicyHook({ mutation, organizationPolicy }: AuthRuntime) {
  return createAuthMiddleware(async (ctx) => {
    enforcePasswordChangeRevocation(ctx.path, ctx.body as Record<string, unknown> | undefined);
    // Server-side guards need the session status to render their own transport-specific
    // denial. HTTP get-session still enforces status here.
    if (ctx.path === '/get-session' && !ctx.request) return;
    const session = await resolveRequestSession(ctx);
    if (ctx.path === '/sign-out') return;
    if (session) {
      await assertActiveUser(mutation.client, session.user.id);
      await mutation.recordActor(session.user.id);
    }
    await admitEmailLink(ctx, session?.user);
    if (!session) return;
    await withApiErrors(async () => {
      if (VERIFIED_EMAIL_PATHS.has(ctx.path)) requireVerifiedEmail(session.user);
      if (ctx.path === DELETE_USER_PATH)
        await organizationPolicy.assertCanDeleteAccount(session.user.id);
      await guardOrganizationRequest(organizationPolicy, {
        path: ctx.path,
        body: ctx.body,
        query: ctx.query,
        userId: session.user.id,
        activeOrganizationId: session.session.activeOrganizationId,
      });
    });
    await reissueInvitation(ctx, session.session.activeOrganizationId);
  });
}

function userOptions({ organizationPolicy, emails }: AuthRuntime) {
  return {
    additionalFields: {
      role: { type: 'string', defaultValue: PLATFORM_ROLES.USER, input: false },
      status: { type: 'string', defaultValue: USER_STATUS.ACTIVE, input: false },
    },
    changeEmail: {
      enabled: true,
      // Require control of the current verified mailbox before Better Auth sends the
      // verification message to the new address. A stolen session cookie alone is insufficient.
      sendChangeEmailConfirmation: (data, request) => emails.sendEmailChange(data, request),
    },
    // Email confirmation required — without it a stolen cookie deletes the account in one POST.
    deleteUser: {
      enabled: true,
      beforeDelete: (user) => withApiErrors(() => organizationPolicy.releaseMemberships(user.id)),
      sendDeleteAccountVerification: (data, request) => emails.sendAccountDeletion(data, request),
    },
  } satisfies BetterAuthOptions['user'];
}

function organizationPlugin({ mutation, organizationPolicy, emails }: AuthRuntime) {
  return organization({
    teams: { enabled: true },
    // Without ac/roles the dynamic role endpoints only know Better Auth's own statements, so a
    // tenant could not create a role granting this app's permissions (file:*, audit_log:*)
    // even though PostgresPbacAdapter resolves exactly those from organization_roles.
    ac: organizationAccessControl,
    roles: organizationRoles,
    dynamicAccessControl: { enabled: true },
    disableOrganizationDeletion: true,
    invitationExpiresIn: INVITATION_EXPIRES_IN_SECONDS,
    cancelPendingInvitationsOnReInvite: true,
    organizationHooks: {
      beforeAcceptInvitation: ({ invitation }) =>
        withApiErrors(() =>
          organizationPolicy.assertCanAcceptInvitation(
            { organizationId: invitation.organizationId, userId: invitation.inviterId },
            invitation.role,
          ),
        ),
    },
    sendInvitationEmail: (data, request) =>
      mutation.afterCommit(() => emails.sendInvitation(data, request)),
  });
}

function authPlugins(runtime: AuthRuntime) {
  // sessionBearer lets non-browser clients (WebSocket, mobile, service-to-service) authenticate with
  // `Authorization: Bearer <session-token>`. Better Auth verifies the token signature and maps it
  // to the correctly-named session cookie (incl. the __Secure- prefix under useSecureCookies),
  // which a hand-rolled synthetic cookie can't do reliably.
  return [openAPI(), twoFactor(), sessionBearer, organizationPlugin(runtime)] as const;
}

function passwordOptions({ mutation, emails, authContext }: AuthRuntime) {
  return {
    enabled: true,
    minPasswordLength: 12,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: (data, request) => emails.sendPasswordReset(data, request),
    onPasswordReset: async ({ user }, request) => {
      if (!user.emailVerified)
        await mutation.run(async () => removeUnprovenAccess(await authContext(), user.id));
      await recordPasswordReset({ user }, request);
    },
  } satisfies BetterAuthOptions['emailAndPassword'];
}

function databaseHooks({ mutation, policies }: AuthRuntime) {
  return {
    account: { create: { before: withoutIdToken }, update: { before: withoutIdToken } },
    session: {
      create: {
        before: async (session) => {
          await assertActiveUser(mutation.client, session.userId);
          const organizationId = await policies.session.resolveOrganizationId(session.userId);
          return { data: { ...session, activeOrganizationId: organizationId } };
        },
      },
    },
    user: {
      update: {
        before: async ({ emailVerified }, ctx) => {
          if (ctx?.path !== VERIFY_EMAIL_PATH || !emailVerified) return;
          const opener = await resolveRequestSession(ctx);
          if (!opener) throw signInFirst();
          if (opener.user.emailVerified) return;
          await mutation.run(() => removeAccessBeforeProof(ctx.context, opener.session));
        },
      },
    },
  } satisfies BetterAuthOptions['databaseHooks'];
}

function createAuthInstance(runtime: AuthRuntime, settings: AuthSettings) {
  const { mutation, emails } = runtime;
  const { appName, secret, baseURL, trustedOrigins, socialProviders } = settings;
  return betterAuth({
    hooks: { before: requestPolicyHook(runtime) },
    ...(appName ? { appName } : {}),
    ...(secret ? { secret } : {}),
    ...(baseURL ? { baseURL } : {}),
    database: readSessionInOneQuery(
      translateCustomRoles(readMemberDates(prismaAdapter(mutation.client))),
      mutation.client,
    ),
    ...(Object.keys(socialProviders).length > 0 ? { socialProviders } : {}),
    emailAndPassword: passwordOptions(runtime),
    emailVerification: {
      expiresIn: EMAIL_VERIFICATION_EXPIRES_IN_HOURS * 60 * 60,
      sendOnSignUp: true,
      // requireEmailVerification omitted — blocking unverified sign-in is a product decision.
      sendVerificationEmail: (data, request) => emails.sendEmailVerification(data, request),
    },
    session: SESSION_OPTIONS,
    verification: { storeIdentifier: 'hashed' },
    databaseHooks: databaseHooks(runtime),
    user: userOptions(runtime),
    account: ACCOUNT_OPTIONS,
    trustedOrigins,
    disabledPaths: DISABLED_AUTH_PATHS,
    rateLimit: { enabled: false },
    logger: { log: logBetterAuth },
    advanced: {
      // PostgreSQL makes the UUIDv7 ids. The adapter accepts Uuid columns only for ids that Better
      // Auth makes, so better-auth-contract.integration.spec.ts runs its contract check instead.
      database: { generateId: false, validateSchema: false },
      // Secure whenever the app is served over HTTPS — keyed on the baseURL protocol, NOT NODE_ENV
      // alone, so an HTTPS staging/preview deploy (NODE_ENV != production) still gets Secure +
      // __Secure-. httpOnly + SameSite=Lax are Better Auth defaults; SameSite=None (cross-site) is a
      // deployment-topology call left to the operator.
      useSecureCookies: usesSecureCookies(baseURL),
    },
    plugins: [...authPlugins(runtime)],
  });
}

type AuthInstance = ReturnType<typeof createAuthInstance>;
type CommitFailure = typeof commitDeletionProtocolOutcome;

function createTransactionalWrapper({ mutation, organizationPolicy }: AuthRuntime) {
  return function wrap<Endpoint extends (...args: never[]) => Promise<unknown>>(
    endpoint: Endpoint,
    commitFailure?: CommitFailure,
    needsTransaction: (input: unknown) => boolean = () => true,
  ): Endpoint {
    return new Proxy(endpoint, {
      apply(target, thisArg: unknown, argumentsList: unknown[]) {
        const [input] = argumentsList;
        const work = () => Reflect.apply(target, thisArg, argumentsList) as Promise<unknown>;
        if (!needsTransaction(input)) return work();
        return mutation.run(work, commitFailure).catch((err: unknown) => {
          const refusal = organizationPolicy.refusalOf(err);
          if (!refusal) throw err;
          if (readObjectProperty(input, 'asResponse') === true) return toRefusalResponse(refusal);
          throw toApiError(refusal);
        });
      },
    });
  };
}

function runMutationsInTransactions(auth: AuthInstance, runtime: AuthRuntime): AuthInstance {
  const { mutation, organizationPolicy } = runtime;
  const wrap = createTransactionalWrapper(runtime);
  return {
    ...auth,
    api: {
      ...auth.api,
      acceptInvitation: wrap(auth.api.acceptInvitation),
      addMember: wrap(auth.api.addMember),
      cancelInvitation: wrap(auth.api.cancelInvitation),
      createInvitation: wrap(auth.api.createInvitation),
      createOrganization: wrap(auth.api.createOrganization),
      createOrgRole: wrap(auth.api.createOrgRole),
      createTeam: wrap(auth.api.createTeam),
      deleteOrgRole: wrap(auth.api.deleteOrgRole),
      leaveOrganization: wrap(auth.api.leaveOrganization),
      removeMember: wrap(auth.api.removeMember),
      removeTeam: wrap(auth.api.removeTeam),
      updateMemberRole: wrap(auth.api.updateMemberRole),
      updateOrgRole: wrap(auth.api.updateOrgRole),
      updateTeam: wrap(auth.api.updateTeam),
      deleteUser: wrap(auth.api.deleteUser, commitDeletionProtocolOutcome, (input) =>
        hasDeletionToken(readObjectProperty(input, 'body')),
      ),
      deleteUserCallback: wrap(auth.api.deleteUserCallback, commitDeletionProtocolOutcome),
    },
    async handler(request: Request) {
      const kind = await authMutation(request);
      if (!kind) return auth.handler(request);
      try {
        return await mutation.run(
          () => auth.handler(request),
          kind === 'deletion' ? commitDeletionProtocolOutcome : undefined,
        );
      } catch (err) {
        const refusal = organizationPolicy.refusalOf(err);
        if (refusal) return toRefusalResponse(refusal);
        throw err;
      }
    },
  };
}

export function createBetterAuth(
  rootPrisma: PrismaClient,
  mail: AuthMailDispatcher,
  i18n: I18nService,
  policies: BetterAuthPolicies,
) {
  const mutation = createAuthMutationTransactions(rootPrisma);
  const runtime: AuthRuntime = {
    mutation,
    policies,
    organizationPolicy: policies.organization(mutation.client),
    emails: new AuthEmails(
      new TransactionalEmails({ mail, i18n, frontendBase: resolveFrontendBase() }),
    ),
    authContext: () => auth.$context,
  };
  const auth: AuthInstance = createAuthInstance(runtime, readAuthSettings());
  return runMutationsInTransactions(auth, runtime);
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuth>;

// FRONTEND_BASE_URL required in production — falling back to API origin means email links 404 in a browser.
export function resolveFrontendBase(): string {
  const raw = process.env['FRONTEND_BASE_URL']?.trim();
  if (raw) return raw.replace(/\/+$/, '');

  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(
      'FRONTEND_BASE_URL must be set in production — it is the SPA host that owns ' +
        '/reset, /verify-email, /delete-account and /delete-organization pages. Email links cannot be ' +
        'built without it.',
    );
  }

  // BETTER_AUTH_URL is optional outside production and ships empty in .env.example, so this cannot
  // just read it: an empty origin makes every email link relative, which no mail client can follow
  // and which assertHttpLink rejects outright. Fall through to this process's own origin instead.
  const configured = process.env['BETTER_AUTH_URL']?.trim().replace(/\/+$/, '');
  const apiOrigin = configured || `http://localhost:${process.env['PORT']?.trim() || '3000'}`;
  logger.warn(
    `FRONTEND_BASE_URL not set; falling back to API origin "${apiOrigin}" for dev. ` +
      'Email reset/verify/delete links will 404 in a browser — configure the SPA host before going live.',
  );
  return apiOrigin;
}

function enforcePasswordChangeRevocation(
  path: string,
  body: Record<string, unknown> | undefined,
): void {
  if (path !== '/change-password' || !body) return;
  body['revokeOtherSessions'] = true;
}
