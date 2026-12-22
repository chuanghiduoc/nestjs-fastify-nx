export const TABLE_OWNERS = {
  User: 'modules/users',
  Session: 'modules/sessions',
  Account: 'infra/auth',
  Verification: 'infra/auth',
  Organization: 'modules/organizations',
  Member: 'modules/organizations',
  Invitation: 'modules/organizations',
  Team: 'modules/organizations',
  TeamMember: 'modules/organizations',
  OrganizationRole: 'modules/organizations',
  StoredFile: 'modules/upload',
  OutboxEvent: 'infra/messaging',
  AuditLog: 'modules/audit-log',
  ApiKey: 'modules/api-keys',
  Notification: 'modules/notifications',
  FeatureFlag: 'modules/feature-flags',
  Term: 'modules/terms',
  TermAcceptance: 'modules/terms',
};

export const TABLE_GRANTS = [
  {
    accessor: 'modules/organizations',
    model: 'User',
    reason: 'ListMembers joins the account to search by name or email and to sort by its creation.',
  },
  {
    accessor: 'infra/auth',
    model: 'User',
    reason: 'The Better Auth hooks refuse an account that is not active.',
  },
  {
    accessor: 'infra/auth',
    model: 'Member',
    reason: 'BetterAuthGuard reads the active membership of the caller.',
  },
  {
    accessor: 'infra/auth',
    model: 'Team',
    reason: 'BetterAuthGuard matches the active team to the active organization.',
  },
  {
    accessor: 'infra/auth',
    model: 'TeamMember',
    reason: 'BetterAuthGuard confirms the active team of the caller.',
  },
  {
    accessor: 'infra/authorization',
    model: 'Member',
    reason: 'PostgresPbacAdapter resolves the role of a principal.',
  },
  {
    accessor: 'infra/authorization',
    model: 'OrganizationRole',
    reason: 'PostgresPbacAdapter resolves the permissions of custom roles.',
  },
  {
    accessor: 'apps/api',
    model: 'OutboxEvent',
    reason:
      'OutboxLagCollector reads the oldest pending row and counts parked rows for the outbox gauges.',
  },
  {
    accessor: 'modules/upload',
    model: 'User',
    reason: 'The orphan sweep anti-joins users to find files whose uploader no longer exists.',
  },
  {
    accessor: 'modules/upload',
    model: 'Organization',
    reason: 'The orphan sweep anti-joins organizations to find files of deleted tenants.',
  },
];
