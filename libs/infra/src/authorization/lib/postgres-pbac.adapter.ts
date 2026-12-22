import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import {
  SYSTEM_ROLE_PERMISSIONS,
  isSystemRole,
  parsePermissionStatements,
  type Permission,
} from '@nestjs-fastify-nx/shared';
import {
  REQUEST_CONTEXT_KEYS,
  type AuthorizationCapabilities,
  type Principal,
  type RequestContextStore,
} from '@nestjs-fastify-nx/core';
import type { PolicyContext } from './access-policy';
import {
  BaseAuthorizationAdapter,
  permissionsForNonUserPrincipal,
} from './base-authorization.adapter';

type UserPrincipal = Extract<Principal, { type: 'user' }>;

interface ResolvedMembership {
  readonly role: string | null;
  readonly permissions: readonly Permission[];
}

@Injectable()
export class PostgresPbacAdapter extends BaseAuthorizationAdapter {
  private readonly logger = new Logger(PostgresPbacAdapter.name);
  private readonly membershipsByRequest = new WeakMap<
    RequestContextStore,
    Map<string, Promise<ResolvedMembership>>
  >();

  readonly capabilities: AuthorizationCapabilities = {
    predicateFilter: true,
    hierarchy: false,
    consistency: 'strong',
  };

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(ClsService)
    private readonly cls?: ClsService<RequestContextStore>,
  ) {
    super();
  }

  async permissionsFor(principal: Principal): Promise<readonly Permission[]> {
    if (principal.type !== 'user') return permissionsForNonUserPrincipal(principal) ?? [];
    return (await this.membership(principal)).permissions;
  }

  private membership(principal: UserPrincipal): Promise<ResolvedMembership> {
    const memo = this.requestMemo();
    if (!memo) return this.loadMembership(principal);

    const key = `${principal.organizationId}:${principal.userId}`;
    const cached = memo.get(key);
    if (cached) return cached;

    const pending = this.loadMembership(principal);
    memo.set(key, pending);
    pending.catch(() => {
      if (memo.get(key) === pending) memo.delete(key);
    });
    return pending;
  }

  private requestMemo(): Map<string, Promise<ResolvedMembership>> | undefined {
    if (!this.cls?.isActive()) return undefined;
    const request = this.cls.get();
    const existing = this.membershipsByRequest.get(request);
    if (existing) return existing;
    const created = new Map<string, Promise<ResolvedMembership>>();
    this.membershipsByRequest.set(request, created);
    return created;
  }

  private async loadMembership(principal: UserPrincipal): Promise<ResolvedMembership> {
    const role =
      this.roleResolvedBySessionGuard(principal) ?? (await this.membershipRole(principal));
    if (role === null) return { role: null, permissions: [] };
    return { role, permissions: await this.resolvePermissions(principal.organizationId, role) };
  }

  private roleResolvedBySessionGuard(principal: UserPrincipal): string | undefined {
    if (!this.cls?.isActive()) return undefined;
    const sameCaller =
      this.cls.get(REQUEST_CONTEXT_KEYS.userId) === principal.userId &&
      this.cls.get(REQUEST_CONTEXT_KEYS.organizationId) === principal.organizationId;
    return sameCaller ? this.cls.get(REQUEST_CONTEXT_KEYS.memberRole) : undefined;
  }

  private async membershipRole(principal: UserPrincipal): Promise<string | null> {
    const membership = await this.prisma.writeTarget().member.findUnique({
      where: {
        organizationId_userId: {
          organizationId: principal.organizationId,
          userId: principal.userId,
        },
      },
      select: { role: true },
    });
    return membership?.role ?? null;
  }

  private async resolvePermissions(
    organizationId: string,
    rawRole: string,
  ): Promise<readonly Permission[]> {
    // Better Auth stores a comma-separated list when a member holds several roles.
    const roles = rawRole
      .split(',')
      .map((role) => role.trim())
      .filter((role) => role.length > 0);

    const granted = new Set<Permission>();
    const customRoleNames: string[] = [];

    for (const role of roles) {
      if (isSystemRole(role)) {
        for (const permission of SYSTEM_ROLE_PERMISSIONS[role]) granted.add(permission);
      } else {
        customRoleNames.push(role);
      }
    }

    if (customRoleNames.length === 0) return [...granted];

    const customRoles = await this.prisma.writeTarget().organizationRole.findMany({
      where: { organizationId, role: { in: customRoleNames } },
      select: { role: true, permission: true },
    });

    for (const customRole of customRoles) {
      try {
        const { granted: valid, unknown } = parsePermissionStatements(customRole.permission);
        for (const permission of valid) granted.add(permission);
        if (unknown.length > 0) {
          this.logger.warn(
            { organizationId, role: customRole.role, unknown },
            'Custom role declares permissions outside the catalog; ignoring them',
          );
        }
      } catch {
        // A malformed custom role must not silently widen or narrow access for the whole
        // request: skip it and make the operator aware.
        this.logger.error(
          { organizationId, role: customRole.role },
          'Ignoring custom role with unparseable permission payload',
        );
      }
    }

    return [...granted];
  }

  protected async policyContext(principal: Principal): Promise<PolicyContext> {
    if (principal.type !== 'user') {
      return { principal, permissions: await this.permissionsFor(principal), isMember: true };
    }

    const { role, permissions } = await this.membership(principal);
    return { principal, permissions, isMember: role !== null };
  }
}
