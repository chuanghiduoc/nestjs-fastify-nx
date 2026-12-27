import {
  MEMBERSHIP_INDEPENDENT_PERMISSIONS,
  OWNER_SCOPED_PERMISSIONS,
  RESOURCE_SCOPES,
  resourceTypeOf,
  type Permission,
  type ResourceScope,
} from '@nestjs-fastify-nx/shared';
import type { AccessDecision, CheckRequest, Principal } from '@nestjs-fastify-nx/core';

export const DENIAL_REASONS = {
  crossOrganization: 'resource belongs to another organization',
  notAMember: 'principal is not a member of the organization',
  permissionNotGranted: 'permission not granted',
} as const;

export function scopeOf(permission: Permission): ResourceScope {
  return RESOURCE_SCOPES[resourceTypeOf(permission)];
}

export function requiresMembership(permission: Permission): boolean {
  const scope = scopeOf(permission);
  return scope === 'organization' || scope === 'organization_self';
}

export interface PolicyContext {
  readonly principal: Principal;
  readonly permissions: readonly Permission[];
  readonly isMember: boolean;
}

function holdsMembershipIndependentGrant(principal: Principal, permission: Permission): boolean {
  return principal.type === 'user' && MEMBERSHIP_INDEPENDENT_PERMISSIONS.includes(permission);
}

function holds(context: PolicyContext, permission: Permission): boolean {
  return (
    context.permissions.includes(permission) ||
    holdsMembershipIndependentGrant(context.principal, permission)
  );
}

export function decideWithoutOrganization(
  permissions: readonly Permission[],
): readonly AccessDecision[] {
  return permissions.map((permission) =>
    MEMBERSHIP_INDEPENDENT_PERMISSIONS.includes(permission)
      ? { allowed: true }
      : { allowed: false, reason: DENIAL_REASONS.permissionNotGranted },
  );
}

export function decideAccess(
  context: PolicyContext,
  requests: readonly CheckRequest[],
): readonly AccessDecision[] {
  const { principal, isMember } = context;
  const nonMember = principal.type === 'user' && !isMember;

  return requests.map((request) => {
    if (nonMember && requiresMembership(request.permission)) {
      return { allowed: false, reason: DENIAL_REASONS.notAMember };
    }
    if (
      request.resource?.organizationId &&
      principal.type !== 'system' &&
      request.resource.organizationId !== principal.organizationId
    ) {
      return { allowed: false, reason: DENIAL_REASONS.crossOrganization };
    }
    if (holds(context, request.permission)) return { allowed: true };
    if (
      principal.type === 'user' &&
      isMember &&
      request.resource?.ownerId === principal.userId &&
      OWNER_SCOPED_PERMISSIONS.includes(request.permission)
    ) {
      return { allowed: true };
    }
    return { allowed: false, reason: DENIAL_REASONS.permissionNotGranted };
  });
}
