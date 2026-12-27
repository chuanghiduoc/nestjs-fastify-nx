import {
  ALL_PERMISSIONS,
  SYSTEM_ROLE_PERMISSIONS,
  type Permission,
} from '@nestjs-fastify-nx/shared';
import type {
  AccessDecision,
  AuthorizationPort,
  CheckRequest,
  Principal,
  ResourceRef,
} from '@nestjs-fastify-nx/core';
import { decideAccess, type PolicyContext } from './access-policy';

export function permissionsForNonUserPrincipal(principal: Principal): readonly Permission[] | null {
  if (principal.type === 'system') return SYSTEM_ROLE_PERMISSIONS.owner;
  if (principal.type === 'api_key') {
    const catalog = new Set<string>(ALL_PERMISSIONS);
    return principal.scopes.filter((scope): scope is Permission => catalog.has(scope));
  }
  return null;
}

export abstract class BaseAuthorizationAdapter implements AuthorizationPort {
  abstract permissionsFor(principal: Principal): Promise<readonly Permission[]>;

  protected abstract policyContext(principal: Principal): Promise<PolicyContext>;

  async check(
    principal: Principal,
    permission: Permission,
    resource?: ResourceRef,
  ): Promise<AccessDecision> {
    const [decision] = decideAccess(await this.policyContext(principal), [
      { permission, resource },
    ]);
    return decision ?? { allowed: false, reason: 'no decision produced' };
  }

  async checkMany(
    principal: Principal,
    requests: readonly CheckRequest[],
  ): Promise<readonly AccessDecision[]> {
    return decideAccess(await this.policyContext(principal), requests);
  }
}
