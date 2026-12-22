import { createAccessControl } from 'better-auth/plugins/access';
import { defaultStatements } from 'better-auth/plugins/organization/access';
import {
  ALL_PERMISSIONS,
  PERMISSIONS,
  SYSTEM_ROLES,
  SYSTEM_ROLE_PERMISSIONS,
  groupPermissionsByResource as groupByResource,
  type SystemRole,
} from '@nestjs-fastify-nx/shared';

// Better Auth's own statements govern its organization endpoints; the application catalog governs
// everything else. Merged so a tenant-defined role created through /organization/create-role can
// grant this app's permissions instead of only Better Auth's built-ins.
const statements = {
  ...defaultStatements,
  ...groupByResource(ALL_PERMISSIONS),
} as const;

const AUTH_ACTIONS: Readonly<Record<string, readonly [resource: string, action: string]>> = {
  [PERMISSIONS.MEMBER_INVITE]: ['invitation', 'create'],
  [PERMISSIONS.MEMBER_REMOVE]: ['member', 'delete'],
};

export function withAuthActions(
  granted: Readonly<Record<string, readonly string[]>>,
): Record<string, readonly string[]> {
  const merged = { ...granted };
  for (const [permission, [resource, action]] of Object.entries(AUTH_ACTIONS)) {
    const [grantedResource, grantedAction] = permission.split(':');
    if (!granted[grantedResource]?.includes(grantedAction)) continue;
    if (merged[resource]?.includes(action)) continue;
    merged[resource] = [...(merged[resource] ?? []), action];
  }
  return merged;
}

export const organizationAccessControl = createAccessControl(statements);

function roleFor(role: SystemRole) {
  const appPermissions = groupByResource(SYSTEM_ROLE_PERMISSIONS[role]);
  // Owner and admin also administer the organization itself, which lives in Better Auth's own
  // statements; member-level roles get the application permissions only.
  const administers = role === SYSTEM_ROLES.OWNER || role === SYSTEM_ROLES.ADMIN;
  const isOwner = role === SYSTEM_ROLES.OWNER;
  return organizationAccessControl.newRole({
    ...appPermissions,
    ...(administers
      ? {
          member: [...(appPermissions['member'] ?? []), 'create', 'update', 'delete'],
          invitation: [...(appPermissions['invitation'] ?? []), 'create', 'cancel'],
          team: [...(appPermissions['team'] ?? []), 'create', 'update', 'delete'],
          ac: isOwner ? ['create', 'read', 'update', 'delete'] : ['read'],
        }
      : {}),
  } as never);
}

function grantsOf(granted: Readonly<Record<string, readonly string[]>>): string[] {
  return Object.entries(granted).flatMap(([resource, actions]) =>
    actions.map((action) => `${resource}:${action}`),
  );
}

export function grantsOfSystemRole(role: SystemRole): string[] {
  return grantsOf(organizationRoles[role].statements);
}

export function grantsOfCustomRole(permission: string): string[] {
  return grantsOf(withAuthActions(JSON.parse(permission) as Record<string, string[]>));
}

export const organizationRoles = {
  [SYSTEM_ROLES.OWNER]: roleFor(SYSTEM_ROLES.OWNER),
  [SYSTEM_ROLES.ADMIN]: roleFor(SYSTEM_ROLES.ADMIN),
  [SYSTEM_ROLES.MEMBER]: roleFor(SYSTEM_ROLES.MEMBER),
  [SYSTEM_ROLES.BILLING]: roleFor(SYSTEM_ROLES.BILLING),
  [SYSTEM_ROLES.VIEWER]: roleFor(SYSTEM_ROLES.VIEWER),
};
