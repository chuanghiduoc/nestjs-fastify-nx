import * as catalog from './permission-catalog';
import type {
  CatalogRole,
  ResourceDefinition,
  ResourceScope,
} from './permission-catalog/define-resource';

type CatalogEntry = (typeof catalog)[keyof typeof catalog];

type PermissionOf<TEntry> =
  TEntry extends ResourceDefinition<infer TType, infer TAction> ? `${TType}:${TAction}` : never;

type PermissionKey<TPermission extends string> =
  TPermission extends `${infer TType}:${infer TAction}`
    ? `${Uppercase<TType>}_${Uppercase<TAction>}`
    : never;

export type ResourceType = CatalogEntry['type'];

export type Permission = PermissionOf<CatalogEntry>;

type ResourceTypes = { readonly [TType in ResourceType as Uppercase<TType>]: TType };

type Permissions = {
  readonly [TPermission in Permission as PermissionKey<TPermission>]: TPermission;
};

const RESOURCES: readonly ResourceDefinition<ResourceType>[] = Object.values(catalog).sort(
  (left, right) => (left.type < right.type ? -1 : 1),
);

function permissionsOf(
  actionsOf: (resource: ResourceDefinition) => readonly string[] | undefined,
): readonly Permission[] {
  return RESOURCES.flatMap((resource) =>
    (actionsOf(resource) ?? []).map((action) => `${resource.type}:${action}` as Permission),
  );
}

function permissionsOfRole(role: CatalogRole): readonly Permission[] {
  return permissionsOf(({ roles }) => roles[role]);
}

export const ALL_PERMISSIONS: readonly Permission[] = permissionsOf(({ actions }) => actions);

export const RESOURCE_TYPES = Object.fromEntries(
  RESOURCES.map(({ type }) => [type.toUpperCase(), type]),
) as ResourceTypes;

export const PERMISSIONS = Object.fromEntries(
  ALL_PERMISSIONS.map((permission) => [permission.replace(':', '_').toUpperCase(), permission]),
) as Permissions;

export const RESOURCE_SCOPES = Object.fromEntries(
  RESOURCES.map(({ type, scope }) => [type, scope]),
) as Readonly<Record<ResourceType, ResourceScope>>;

export const OWNER_SCOPED_PERMISSIONS: readonly Permission[] = permissionsOf(
  ({ resourceOwner }) => resourceOwner,
);

export const MEMBERSHIP_INDEPENDENT_PERMISSIONS: readonly Permission[] = permissionsOf(
  ({ nonMember }) => nonMember,
);

export function resourceTypeOf(permission: Permission): ResourceType {
  return permission.split(':')[0] as ResourceType;
}

// Wire format of `organization_roles.permission` — the shape Better Auth's access-control plugin
// reads and writes. Both the PBAC adapter and the role-management endpoints go through these two
// functions so a tenant role written by either path is readable by the other.
export function groupPermissionsByResource(
  permissions: readonly Permission[],
): Record<string, string[]> {
  const grouped: Record<string, string[]> = {};
  for (const permission of permissions) {
    const [resource, action] = permission.split(':');
    if (!resource || !action) continue;
    (grouped[resource] ??= []).push(action);
  }
  return grouped;
}

export interface ParsedPermissionStatements {
  readonly granted: readonly Permission[];
  readonly unknown: readonly string[];
}

export function parsePermissionStatements(raw: string): ParsedPermissionStatements {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') return { granted: [], unknown: [] };

  const granted: Permission[] = [];
  const unknown: string[] = [];
  for (const [resource, actions] of Object.entries(parsed as Record<string, unknown>)) {
    if (!Array.isArray(actions)) continue;
    for (const action of actions) {
      if (typeof action !== 'string') continue;
      const candidate = `${resource}:${action}`;
      if ((ALL_PERMISSIONS as readonly string[]).includes(candidate)) {
        granted.push(candidate as Permission);
      } else {
        unknown.push(candidate);
      }
    }
  }
  return { granted, unknown };
}

// System roles ship with the product and cannot be edited by a tenant; custom roles live in
// `organization_roles` and are resolved on top of these.
export const SYSTEM_ROLES = {
  OWNER: 'owner',
  ADMIN: 'admin',
  MEMBER: 'member',
  BILLING: 'billing',
  VIEWER: 'viewer',
} as const;

export type SystemRole = (typeof SYSTEM_ROLES)[keyof typeof SYSTEM_ROLES];

const ADMIN_PERMISSIONS: readonly Permission[] = ALL_PERMISSIONS.filter(
  (permission) => permission !== PERMISSIONS.ORGANIZATION_DELETE,
);

export const SYSTEM_ROLE_PERMISSIONS: Readonly<Record<SystemRole, readonly Permission[]>> = {
  [SYSTEM_ROLES.OWNER]: ALL_PERMISSIONS,
  [SYSTEM_ROLES.ADMIN]: ADMIN_PERMISSIONS,
  [SYSTEM_ROLES.MEMBER]: permissionsOfRole(SYSTEM_ROLES.MEMBER),
  [SYSTEM_ROLES.BILLING]: permissionsOfRole(SYSTEM_ROLES.BILLING),
  [SYSTEM_ROLES.VIEWER]: permissionsOfRole(SYSTEM_ROLES.VIEWER),
};

export function isSystemRole(role: string): role is SystemRole {
  return Object.hasOwn(SYSTEM_ROLE_PERMISSIONS, role);
}

export function parseMemberRoles(rawRole: string): string[] {
  const names = rawRole
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  return [...new Set(names)];
}
