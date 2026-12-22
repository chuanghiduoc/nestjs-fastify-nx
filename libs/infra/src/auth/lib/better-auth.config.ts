import { Logger } from '@nestjs/common';
import { betterAuth } from 'better-auth';
import type { BetterAuthOptions } from 'better-auth';
import {
  APIError,
  createAuthMiddleware,
  dispatchAuthEndpoint,
  getAuthoritativeSessionFromCtx,
  getSession,
} from 'better-auth/api';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { bearer, openAPI, organization } from 'better-auth/plugins';
import type { PrismaClient } from '@nestjs-fastify-nx/infra/database';
import type { I18nService } from 'nestjs-i18n';
import { resolveRequestLocale, translateOrFallback } from '@nestjs-fastify-nx/infra/i18n';
import type { AuthPolicies } from './auth-policies';
import { usesSecureCookies } from './session-cookie';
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
import { I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import {
  EMAIL_TEMPLATES,
  PLATFORM_ROLES,
  USER_STATUS,
  type EmailTemplate,
} from '@nestjs-fastify-nx/shared';
export interface AuthMailDispatcher {
  send(opts: {
    to: string;
    subject: string;
    body: string;
    templateId?: EmailTemplate;
  }): Promise<void>;
}

const logger = new Logger('BetterAuth');

const INVITATION_EXPIRES_IN_SECONDS = 60 * 60 * 48;
const EMAIL_VERIFICATION_EXPIRES_IN_HOURS = 24;

const SESSION_EXPIRES_IN_SECONDS = 7 * 24 * 60 * 60;
const SESSION_UPDATE_AGE_SECONDS = 24 * 60 * 60;
const SESSION_COOKIE_CACHE_MAX_AGE_SECONDS = 60;

const DISABLED_AUTH_PATHS = ['/list-sessions'];
const DELETE_USER_PATH = '/delete-user';

type SessionResolutionContext = Parameters<typeof getAuthoritativeSessionFromCtx>[0];

interface RequestSession {
  user: { id: string };
  session: { activeOrganizationId?: string | null };
}

async function resolveRequestSession(
  ctx: SessionResolutionContext,
): Promise<RequestSession | null> {
  if (!ctx.headers?.has('authorization')) return getAuthoritativeSessionFromCtx(ctx);
  const resolved = await dispatchAuthEndpoint(getSession(), {
    context: { ...ctx.context, session: null },
    headers: ctx.headers,
    query: { disableCookieCache: true, disableRefresh: true },
  });
  return resolved as RequestSession | null;
}

type OAuthCredentials = { clientId: string; clientSecret: string };

// Returns a provider's OAuth pair only when BOTH id and secret are set, so a
// half-configured provider stays disabled rather than failing at request time.
function readOAuthPair(prefix: string): OAuthCredentials | undefined {
  const clientId = process.env[`${prefix}_CLIENT_ID`]?.trim();
  const clientSecret = process.env[`${prefix}_CLIENT_SECRET`]?.trim();
  if (!clientId || !clientSecret) return undefined;
  return { clientId, clientSecret };
}

// Enables only the social providers whose credentials are present. Each provider
// is opt-in via env — no env means the provider is simply absent from the config.
export function buildSocialProviders(): NonNullable<BetterAuthOptions['socialProviders']> {
  const providers: NonNullable<BetterAuthOptions['socialProviders']> = {};
  const google = readOAuthPair('GOOGLE');
  if (google) providers.google = google;
  const github = readOAuthPair('GITHUB');
  if (github) providers.github = github;
  const facebook = readOAuthPair('FACEBOOK');
  if (facebook) providers.facebook = facebook;
  return providers;
}

function readObjectProperty(input: unknown, key: string): unknown {
  if (typeof input !== 'object' || input === null) return undefined;
  return (input as Record<string, unknown>)[key];
}

export function createBetterAuth(
  rootPrisma: PrismaClient,
  mail: AuthMailDispatcher,
  i18n: I18nService,
  policies: AuthPolicies,
) {
  const mutation = createAuthMutationTransactions(rootPrisma);
  const prisma = mutation.client;
  const organizationPolicy = policies.organization(prisma);
  const secret = process.env['BETTER_AUTH_SECRET'];
  const baseURL = process.env['BETTER_AUTH_URL'];
  const frontendBase = resolveFrontendBase();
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

  const assertActiveUser = async (userId: string): Promise<void> => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { status: true },
    });
    if (user?.status !== USER_STATUS.ACTIVE) {
      throw new APIError('FORBIDDEN', { message: 'Account is not active' });
    }
  };

  const auth = betterAuth({
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        enforcePasswordChangeRevocation(ctx.path, ctx.body as Record<string, unknown> | undefined);
        if (ctx.path === '/sign-out') return;
        // Server-side guards need the session status to render their own transport-specific
        // denial. HTTP get-session still enforces status here, including cached cookies.
        if (ctx.path === '/get-session' && !ctx.request) return;
        const session = await resolveRequestSession(ctx);
        if (!session) return;
        await assertActiveUser(session.user.id);
        await withApiErrors(async () => {
          if (ctx.path === DELETE_USER_PATH)
            await organizationPolicy.assertCanDeleteAccount(session.user.id);
          await guardOrganizationRequest(organizationPolicy, {
            path: ctx.path,
            body: ctx.body,
            userId: session.user.id,
            activeOrganizationId: session.session.activeOrganizationId,
          });
        });
      }),
    },
    ...(secret ? { secret } : {}),
    ...(baseURL ? { baseURL } : {}),
    database: translateCustomRoles(prismaAdapter(prisma, { provider: 'postgresql' })),
    ...(enabledProviders.length > 0 ? { socialProviders } : {}),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }, request) => {
        const lang = resolveRequestLocale(request);
        const link = `${frontendBase}/reset?token=${encodeURIComponent(token)}`;
        const keys = I18N_KEYS.emails.password_reset;
        const body = await renderAuthEmail(i18n, lang, keys, [
          { kind: 'greeting', name: user.name },
          { kind: 'text', key: 'lead' },
          { kind: 'link', link },
          { kind: 'text', key: 'ignore' },
        ]);
        await sendAuthEmail({
          mail,
          i18n,
          to: user.email,
          lang,
          subjectKey: keys.subject,
          templateId: EMAIL_TEMPLATES.PASSWORD_RESET,
          body,
        });
      },
    },
    emailVerification: {
      expiresIn: EMAIL_VERIFICATION_EXPIRES_IN_HOURS * 60 * 60,
      sendOnSignUp: true,
      // requireEmailVerification omitted — blocking unverified sign-in is a product decision.
      sendVerificationEmail: async ({ user, token }, request) => {
        const lang = resolveRequestLocale(request);
        const link = `${frontendBase}/verify-email?token=${encodeURIComponent(token)}`;
        const keys = I18N_KEYS.emails.email_verification;
        const body = await renderAuthEmail(i18n, lang, keys, [
          { kind: 'greeting', name: user.name },
          { kind: 'text', key: 'lead' },
          { kind: 'link', link },
          {
            kind: 'text',
            key: 'expiry',
            args: { hours: String(EMAIL_VERIFICATION_EXPIRES_IN_HOURS) },
          },
        ]);
        await sendAuthEmail({
          mail,
          i18n,
          to: user.email,
          lang,
          subjectKey: keys.subject,
          templateId: EMAIL_TEMPLATES.EMAIL_VERIFICATION,
          body,
        });
      },
    },
    session: {
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      cookieCache: {
        enabled: true,
        maxAge: SESSION_COOKIE_CACHE_MAX_AGE_SECONDS,
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            await assertActiveUser(session.userId);
            const organizationId = await policies.session.resolveOrganizationId(session.userId);
            return { data: { ...session, activeOrganizationId: organizationId } };
          },
        },
      },
    },
    user: {
      additionalFields: {
        role: { type: 'string', defaultValue: PLATFORM_ROLES.USER, input: false },
        status: { type: 'string', defaultValue: USER_STATUS.ACTIVE, input: false },
      },
      changeEmail: {
        enabled: true,
        // Require control of the current verified mailbox before Better Auth sends the
        // verification message to the new address. A stolen session cookie alone is insufficient.
        sendChangeEmailConfirmation: async ({ user, newEmail, token }, request) => {
          const lang = resolveRequestLocale(request);
          const link = `${frontendBase}/verify-email?token=${encodeURIComponent(token)}`;
          const keys = I18N_KEYS.emails.email_change;
          const body = await renderAuthEmail(i18n, lang, keys, [
            { kind: 'greeting', name: user.name },
            { kind: 'text', key: 'lead' },
            { kind: 'text', key: 'target', args: { newEmail: escapeHtml(newEmail) } },
            { kind: 'link', link },
            { kind: 'text', key: 'not_you' },
          ]);
          await sendAuthEmail({
            mail,
            i18n,
            to: user.email,
            lang,
            subjectKey: keys.subject,
            templateId: EMAIL_TEMPLATES.EMAIL_CHANGE_CONFIRMATION,
            body,
          });
        },
      },
      // Email confirmation required — without it a stolen cookie deletes the account in one POST.
      deleteUser: {
        enabled: true,
        beforeDelete: (user) => withApiErrors(() => organizationPolicy.releaseMemberships(user.id)),
        sendDeleteAccountVerification: async ({ user, token }, request) => {
          const lang = resolveRequestLocale(request);
          const link = `${frontendBase}/delete-account?token=${encodeURIComponent(token)}`;
          const keys = I18N_KEYS.emails.account_deletion;
          const body = await renderAuthEmail(i18n, lang, keys, [
            { kind: 'greeting', name: user.name },
            { kind: 'text', key: 'warning' },
            { kind: 'text', key: 'confirm' },
            { kind: 'link', link },
            { kind: 'text', key: 'not_you' },
          ]);
          await sendAuthEmail({
            mail,
            i18n,
            to: user.email,
            lang,
            subjectKey: keys.subject,
            templateId: EMAIL_TEMPLATES.ACCOUNT_DELETION,
            body,
          });
        },
      },
    },
    account: {
      // OAuth access/refresh/id tokens are credentials. Better Auth stores them as plaintext
      // unless encryption is explicitly enabled.
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        // Better Auth already links matching accounts when the provider confirms the email.
        // Do not use trustedProviders here: it bypasses that provider verification signal.
      },
    },
    trustedOrigins,
    disabledPaths: DISABLED_AUTH_PATHS,
    rateLimit: { enabled: false },
    advanced: {
      database: { generateId: false }, // Postgres owns PKs via uuidv7() — B-tree friendly.
      // Secure whenever the app is served over HTTPS — keyed on the baseURL protocol, NOT NODE_ENV
      // alone, so an HTTPS staging/preview deploy (NODE_ENV != production) still gets Secure +
      // __Secure-. httpOnly + SameSite=Lax are Better Auth defaults; SameSite=None (cross-site) is a
      // deployment-topology call left to the operator.
      useSecureCookies: usesSecureCookies(baseURL),
    },
    // bearer() lets non-browser clients (WebSocket, mobile, service-to-service) authenticate with
    // `Authorization: Bearer <session-token>`. Better Auth verifies the token signature and maps it
    // to the correctly-named session cookie (incl. the __Secure- prefix under useSecureCookies),
    // which a hand-rolled synthetic cookie can't do reliably.
    plugins: [
      openAPI(),
      bearer(),
      organization({
        teams: { enabled: true },
        // Without ac/roles the dynamic role endpoints only know Better Auth's own statements, so a
        // tenant could not create a role granting this app's permissions (file:*, audit_log:*)
        // even though PostgresPbacAdapter resolves exactly those from organization_roles.
        ac: organizationAccessControl,
        roles: organizationRoles,
        dynamicAccessControl: { enabled: true },
        invitationExpiresIn: INVITATION_EXPIRES_IN_SECONDS,
        cancelPendingInvitationsOnReInvite: true,
        organizationHooks: {
          beforeAcceptInvitation: ({ invitation }) =>
            withApiErrors(() =>
              organizationPolicy.assertRolesDefined(invitation.organizationId, invitation.role),
            ),
        },
        sendInvitationEmail: (data, request) =>
          mutation.afterCommit(async () => {
            const lang = resolveRequestLocale(request);
            const link = `${frontendBase}/accept-invitation?id=${encodeURIComponent(data.id)}`;
            const keys = I18N_KEYS.emails.organization_invitation;
            const inviterName = data.inviter.user.name || data.inviter.user.email;
            const body = await renderAuthEmail(i18n, lang, keys, [
              { kind: 'greeting' },
              {
                kind: 'text',
                key: 'lead',
                args: {
                  inviter: escapeHtml(inviterName),
                  organization: escapeHtml(data.organization.name),
                },
              },
              { kind: 'text', key: 'role', args: { role: escapeHtml(data.role) } },
              { kind: 'text', key: 'accept' },
              { kind: 'link', link },
              {
                kind: 'text',
                key: 'expiry',
                args: { expiresAt: data.invitation.expiresAt.toISOString() },
              },
            ]);
            await sendAuthEmail({
              mail,
              i18n,
              to: data.email,
              lang,
              subjectKey: keys.subject,
              subjectArgs: { organization: data.organization.name },
              templateId: EMAIL_TEMPLATES.ORGANIZATION_INVITATION,
              body,
            });
          }),
      }),
    ],
  });

  function wrap<Endpoint extends (...args: never[]) => Promise<unknown>>(
    endpoint: Endpoint,
    needsTransaction: (input: unknown) => boolean,
    useDeletionProtocol = false,
  ): Endpoint {
    return new Proxy(endpoint, {
      apply(target, thisArg: unknown, argumentsList: unknown[]) {
        const [input] = argumentsList;
        const work = () => Reflect.apply(target, thisArg, argumentsList) as Promise<unknown>;
        if (!needsTransaction(input)) return work();
        return mutation
          .run(work, useDeletionProtocol ? commitDeletionProtocolOutcome : undefined)
          .catch((err: unknown) => {
            const refusal = organizationPolicy.refusalOf(err);
            if (!refusal) throw err;
            if (readObjectProperty(input, 'asResponse') === true) return toRefusalResponse(refusal);
            throw toApiError(refusal);
          });
      },
    });
  }

  const transactionalAuth: typeof auth = {
    ...auth,
    api: {
      ...auth.api,
      acceptInvitation: wrap(auth.api.acceptInvitation, () => true),
      createInvitation: wrap(auth.api.createInvitation, () => true),
      deleteOrgRole: wrap(auth.api.deleteOrgRole, () => true),
      updateOrgRole: wrap(auth.api.updateOrgRole, () => true),
      deleteUser: wrap(
        auth.api.deleteUser,
        (input) => hasDeletionToken(readObjectProperty(input, 'body')),
        true,
      ),
      deleteUserCallback: wrap(auth.api.deleteUserCallback, () => true, true),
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
  return transactionalAuth;
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuth>;

// FRONTEND_BASE_URL required in production — falling back to API origin means email links 404 in a browser.
export function resolveFrontendBase(): string {
  const raw = process.env['FRONTEND_BASE_URL']?.trim();
  if (raw) return raw.replace(/\/+$/, '');

  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(
      'FRONTEND_BASE_URL must be set in production — it is the SPA host that owns ' +
        '/reset, /verify-email and /delete-account pages. Email links cannot be ' +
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

// One layout for every transactional email: the five templates differ only in their paragraphs,
// so the markup, the inline style and the escaping rule are maintained in one place.
function emailLayout(paragraphs: readonly string[]): string {
  const body = paragraphs.map((paragraph) => `<p>${paragraph}</p>`).join('\n');
  return `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.5">
${body}
</body></html>`;
}

// Links are the only interpolation that is a URL rather than translated copy.
function linkParagraph(link: string): string {
  const escaped = escapeHtml(assertHttpLink(link));
  return `<a href="${escaped}">${escaped}</a>`;
}

async function greeting(
  i18n: I18nService,
  lang: string,
  namespaceKeys: { greeting: string; greeting_named: string },
  name?: string,
): Promise<string> {
  if (name) {
    return translateOrFallback(i18n, namespaceKeys.greeting_named, {
      lang,
      args: { name: escapeHtml(name) },
    });
  }
  return translateOrFallback(i18n, namespaceKeys.greeting, { lang });
}

type EmailParagraphSpec<T> =
  | { kind: 'greeting'; name?: string }
  | { kind: 'link'; link: string }
  | { kind: 'text'; key: keyof T & string; args?: Record<string, unknown> };

async function renderAuthEmail<
  T extends Record<string, string> & { greeting: string; greeting_named: string },
>(
  i18n: I18nService,
  lang: string,
  keys: T,
  specs: readonly EmailParagraphSpec<T>[],
): Promise<string> {
  const paragraphs = await Promise.all(
    specs.map((spec) => {
      switch (spec.kind) {
        case 'greeting':
          return greeting(i18n, lang, keys, spec.name);
        case 'link':
          return Promise.resolve(linkParagraph(spec.link));
        case 'text':
          return translateOrFallback(i18n, keys[spec.key], { lang, args: spec.args });
      }
    }),
  );
  return emailLayout(paragraphs);
}

interface SendAuthEmailParams {
  mail: AuthMailDispatcher;
  i18n: I18nService;
  to: string;
  lang: string;
  subjectKey: string;
  subjectArgs?: Record<string, unknown>;
  templateId: EmailTemplate;
  body: string;
}

async function sendAuthEmail(params: SendAuthEmailParams): Promise<void> {
  const subject = await translateOrFallback(params.i18n, params.subjectKey, {
    lang: params.lang,
    args: params.subjectArgs,
  });
  await params.mail.send({
    to: params.to,
    subject,
    body: params.body,
    templateId: params.templateId,
  });
}

const EMAIL_LINK_PROTOCOLS = new Set(['http:', 'https:']);

export function enforcePasswordChangeRevocation(
  path: string,
  body: Record<string, unknown> | undefined,
): void {
  if (path !== '/change-password' || !body) return;
  body['revokeOtherSessions'] = true;
}

export function assertHttpLink(link: string): string {
  let protocol: string;
  try {
    protocol = new URL(link).protocol;
  } catch {
    throw new Error('Refusing to embed an unparseable link in an email — check FRONTEND_BASE_URL');
  }
  if (!EMAIL_LINK_PROTOCOLS.has(protocol)) {
    throw new Error(
      `Refusing to embed a "${protocol}" link in an email — check FRONTEND_BASE_URL (http/https only)`,
    );
  }
  return link;
}

// Escapes the five characters that can break out of HTML text or a quoted attribute. Scheme safety
// for hrefs is assertHttpLink's job, not this function's.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
