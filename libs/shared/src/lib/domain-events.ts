// Single source of truth for domain event names. These are a published contract, not internal
// identifiers: they are written by Postgres triggers (prisma/migrations), matched by @OnEvent
// subscriptions in another process, and stored in outbox_events rows that outlive any deploy —
// so a rename is a breaking change and must be paired with a migration.
export const DOMAIN_EVENTS = {
  USERS_REGISTERED: 'users.registered',
  USERS_LOGGED_IN: 'users.logged_in',
  USERS_LOGGED_OUT: 'users.logged_out',
  USERS_BANNED: 'users.banned',
  USERS_UNBANNED: 'users.unbanned',
  ORGANIZATIONS_CREATED: 'organizations.created',
  ORGANIZATIONS_DELETED: 'organizations.deleted',
  ORGANIZATIONS_MEMBER_ADDED: 'organizations.member_added',
  ORGANIZATIONS_MEMBER_REMOVED: 'organizations.member_removed',
  ORGANIZATIONS_MEMBER_ROLE_UPDATED: 'organizations.member_role_updated',
  ORGANIZATIONS_ROLE_CHANGED: 'organizations.role_changed',
  ORGANIZATIONS_TEAM_CREATED: 'organizations.team_created',
  ORGANIZATIONS_TEAM_RENAMED: 'organizations.team_renamed',
  ORGANIZATIONS_TEAM_DELETED: 'organizations.team_deleted',
  ORGANIZATIONS_INVITATION_CANCELED: 'organizations.invitation_canceled',
  ORGANIZATIONS_DELETION_SCHEDULED: 'organizations.deletion_scheduled',
  ORGANIZATIONS_DELETION_CANCELED: 'organizations.deletion_canceled',
  FEATURE_FLAGS_CREATED: 'feature_flags.created',
  FEATURE_FLAGS_UPDATED: 'feature_flags.updated',
  FEATURE_FLAGS_DELETED: 'feature_flags.deleted',
  API_KEYS_ISSUED: 'api_keys.issued',
  API_KEYS_REVOKED: 'api_keys.revoked',
  TERMS_CREATED: 'terms.created',
  TERMS_PUBLISHED: 'terms.published',
  FILES_DELETED: 'files.deleted',
} as const;

export type DomainEventType = (typeof DOMAIN_EVENTS)[keyof typeof DOMAIN_EVENTS];

export const PUBLISHER_DOMAIN_EVENTS: ReadonlySet<string> = new Set([
  DOMAIN_EVENTS.USERS_BANNED,
  DOMAIN_EVENTS.USERS_UNBANNED,
  DOMAIN_EVENTS.ORGANIZATIONS_DELETION_SCHEDULED,
  DOMAIN_EVENTS.ORGANIZATIONS_DELETION_CANCELED,
  DOMAIN_EVENTS.FEATURE_FLAGS_CREATED,
  DOMAIN_EVENTS.FEATURE_FLAGS_UPDATED,
  DOMAIN_EVENTS.FEATURE_FLAGS_DELETED,
  DOMAIN_EVENTS.API_KEYS_ISSUED,
  DOMAIN_EVENTS.API_KEYS_REVOKED,
  DOMAIN_EVENTS.TERMS_CREATED,
  DOMAIN_EVENTS.TERMS_PUBLISHED,
  DOMAIN_EVENTS.FILES_DELETED,
]);
