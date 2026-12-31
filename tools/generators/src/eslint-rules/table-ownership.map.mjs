import { PROJECT } from './project.map.mjs';

export const TABLE_OWNERS = {
  User: 'modules/users',
  Session: 'modules/sessions',
  Account: 'infra/auth',
  Verification: 'infra/auth',
  TwoFactor: 'infra/auth',
  Organization: 'modules/organizations',
  Member: 'modules/organizations',
  Invitation: 'modules/organizations',
  Team: 'modules/organizations',
  TeamMember: 'modules/organizations',
  OrganizationRole: 'modules/organizations',
  OrganizationDeletion: 'modules/organizations',
  StoredFile: 'modules/upload',
  OutboxEvent: 'infra/messaging',
  AuditLog: 'modules/audit-log',
  ApiKey: 'modules/api-keys',
  Notification: 'modules/notifications',
  FeatureFlag: 'modules/feature-flags',
  Term: 'modules/terms',
  TermAcceptance: 'modules/terms',
  ...PROJECT.tableOwners,
};

export const TABLES_WITHOUT_RLS = {
  Member: 'The guard reads the membership to find the organization of the caller.',
  OrganizationRole: 'The permission check reads the custom roles before a tenant scope is open.',
  Invitation: 'A user who is not a member yet reads and accepts the invitation.',
  Team: 'Better Auth writes the teams with a client that opens no tenant scope.',
  ApiKey: 'The guard finds the key by its hash before the organization is known.',
  OutboxEvent:
    'The api writes events without an organization and counts the backlog of all of them.',
  ...PROJECT.tablesWithoutRls,
};

const GUARD_SPEC = 'libs/infra/src/auth/lib/better-auth.guard.integration.spec.ts';
const SESSION_LOOKUP_SPEC = 'libs/infra/src/auth/lib/session-lookup-adapter.integration.spec.ts';
const PBAC_SPEC = 'libs/infra/src/authorization/lib/postgres-pbac.adapter.integration.spec.ts';
const FILE_MAINTENANCE_SPEC = 'libs/modules/src/upload/upload-maintenance.integration.spec.ts';

export const TABLE_GRANTS = [
  {
    accessor: 'modules/organizations',
    model: 'User',
    reason:
      'ListMembers joins the account to return it and to search by name, email or status. The acceptance of an invitation reads the status of the inviter.',
    test: 'libs/modules/src/organizations/members.integration.spec.ts',
  },
  {
    accessor: 'modules/upload',
    model: 'User',
    reason: 'The orphan sweep anti-joins users to find files whose uploader no longer exists.',
    test: FILE_MAINTENANCE_SPEC,
  },
  {
    accessor: 'modules/upload',
    model: 'Organization',
    reason: 'The orphan sweep anti-joins organizations to find files of deleted tenants.',
    test: FILE_MAINTENANCE_SPEC,
  },
  {
    accessor: 'infra/auth',
    model: 'User',
    reason: 'The Better Auth hooks refuse an account that is not active.',
    test: 'apps/api/e2e/security/auth-surface.e2e-spec.ts',
  },
  {
    accessor: 'infra/auth',
    model: 'Session',
    reason: 'Each authenticated request reads the session and its user in one SQL statement.',
    test: SESSION_LOOKUP_SPEC,
  },
  {
    accessor: 'infra/auth',
    model: 'Member',
    reason: 'BetterAuthGuard reads the active membership of the caller.',
    test: GUARD_SPEC,
  },
  {
    accessor: 'infra/auth',
    model: 'Team',
    reason: 'BetterAuthGuard matches the active team to the active organization.',
    test: GUARD_SPEC,
  },
  {
    accessor: 'infra/auth',
    model: 'TeamMember',
    reason: 'BetterAuthGuard confirms the active team of the caller.',
    test: GUARD_SPEC,
  },
  {
    accessor: 'infra/authorization',
    model: 'Member',
    reason: 'PostgresPbacAdapter resolves the role of a principal.',
    test: PBAC_SPEC,
  },
  {
    accessor: 'infra/authorization',
    model: 'OrganizationRole',
    reason: 'PostgresPbacAdapter resolves the permissions of custom roles.',
    test: PBAC_SPEC,
  },
  {
    accessor: 'apps/api',
    model: 'OutboxEvent',
    reason:
      'OutboxLagCollector reads the oldest pending row and counts parked rows for the outbox gauges.',
    test: 'apps/api/src/common/metrics/outbox-lag.collector.integration.spec.ts',
  },
  ...PROJECT.tableGrants,
];
