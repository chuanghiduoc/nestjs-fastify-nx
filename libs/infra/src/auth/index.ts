export type { BetterAuthInstance } from './lib/better-auth.config';
export type { AuthMailDispatcher } from './lib/transactional-emails';
export { TransactionalEmails, escapeHtml } from './lib/transactional-emails';
export { EmailNotQueuedError } from './lib/auth-mail-dispatcher';
export type { AuthenticatedSession } from './lib/better-auth.types';
export { BETTER_AUTH_INSTANCE } from './lib/better-auth-instance.token';
export { BetterAuthModule } from './lib/better-auth.module';
export { AuthMaintenanceModule } from './lib/auth-maintenance.module';
export { VerificationRetentionService } from './lib/verification-retention.service';
export type {
  ApiKeyAuthenticator,
  AuthPolicies,
  AuthSessionPolicy,
  BetterAuthPolicies,
  InvitationRequest,
  MemberRoleChange,
  OrganizationActor,
  OrganizationMemberReference,
  OrganizationPolicy,
  OrganizationPolicyFactory,
  OrganizationReader,
  OrganizationRoleReference,
} from './lib/auth-policies';
export { grantsOfCustomRole, grantsOfSystemRole } from './lib/organization-access-control';
export { BetterAuthGuard } from './lib/better-auth.guard';
export { RolesGuard } from './lib/roles.guard';
export { Roles } from './lib/roles.decorator';
export { Public, IS_PUBLIC_KEY } from './lib/public.decorator';
export { AnySignedInCaller, ANY_SIGNED_IN_CALLER_KEY } from './lib/any-signed-in-caller.decorator';
export { CurrentUser } from './lib/current-user.decorator';
export { RequestLocale } from './lib/request-locale.decorator';
export { requireOrganizationId } from './lib/require-organization';
export { requireVerifiedEmail } from './lib/require-verified-email';
export { emailOfPasswordReset } from './lib/password-reset-owner';
export { isSessionTokenCookie, sessionCookieName, usesSecureCookies } from './lib/session-cookie';
export { readSessionToken } from './lib/session-token';
export { ApiKeyGuard } from './lib/api-key.guard';
export { AllowApiKey, ALLOW_API_KEY_KEY } from './lib/allow-api-key.decorator';
export type { AuthenticatedApiKey } from './lib/api-key.types';
export { CurrentApiKey } from './lib/current-api-key.decorator';
export { resolveOrganizationId } from './lib/resolve-organization';
export { requestOf, isPublic } from './lib/request-context';
