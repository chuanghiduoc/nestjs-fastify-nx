import type { Permission, ResourceType } from '@nestjs-fastify-nx/shared';

export const AUTHORIZATION_PORT = Symbol('AUTHORIZATION_PORT');

export type Principal =
  | {
      readonly type: 'user';
      readonly userId: string;
      readonly organizationId: string;
    }
  | {
      readonly type: 'api_key';
      readonly apiKeyId: string;
      readonly organizationId: string;
      readonly scopes: readonly string[];
    }
  | { readonly type: 'system'; readonly reason: string };

export interface ResourceRef {
  readonly type: ResourceType;
  readonly id: string;
  readonly ownerId?: string;
  readonly organizationId?: string;
}

export interface AccessDecision {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface CheckRequest {
  readonly permission: Permission;
  readonly resource?: ResourceRef;
}

export interface AuthorizationPort {
  check(
    principal: Principal,
    permission: Permission,
    resource?: ResourceRef,
  ): Promise<AccessDecision>;

  checkMany(
    principal: Principal,
    requests: readonly CheckRequest[],
  ): Promise<readonly AccessDecision[]>;

  permissionsFor(principal: Principal): Promise<readonly Permission[]>;
}
