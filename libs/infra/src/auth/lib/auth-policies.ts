import type { DomainException } from '@nestjs-fastify-nx/core';
import type { DatabaseQueries } from '@nestjs-fastify-nx/infra/database';
import type { Permission } from '@nestjs-fastify-nx/shared';
import type { AuthenticatedApiKey } from './api-key.types';

export const AUTH_POLICIES = Symbol('AUTH_POLICIES');

export interface AuthSessionPolicy {
  resolveOrganizationId(userId: string): Promise<string>;
}

export interface OrganizationActor {
  readonly organizationId: string;
  readonly userId: string;
}

export interface OrganizationReader {
  readonly userId: string;
  readonly organizationId?: string;
  readonly organizationSlug?: string;
}

export interface InvitationRequest {
  readonly email: string;
  readonly roles: readonly string[];
  readonly teamIds: readonly unknown[];
}

export interface OrganizationRoleReference {
  readonly id?: string;
  readonly name?: string;
}

export type OrganizationMemberReference = { readonly id: string } | { readonly email: string };

export interface MemberRoleChange {
  readonly member: OrganizationMemberReference;
  readonly roles: readonly string[];
}

export interface OrganizationPolicy {
  assertCanRead(reader: OrganizationReader, permissions: readonly Permission[]): Promise<void>;
  assertCanInvite(actor: OrganizationActor, invitation: InvitationRequest): Promise<void>;
  assertCanChangeMemberRole(actor: OrganizationActor, change: MemberRoleChange): Promise<void>;
  assertCanRemoveMember(
    actor: OrganizationActor,
    member: OrganizationMemberReference,
  ): Promise<void>;
  assertCanCreateRole(actor: OrganizationActor): Promise<void>;
  assertCanUpdateRole(actor: OrganizationActor, role: OrganizationRoleReference): Promise<void>;
  assertCanRetireRole(actor: OrganizationActor, role: OrganizationRoleReference): Promise<void>;
  assertCanAcceptInvitation(inviter: OrganizationActor, rawRole: string): Promise<void>;
  serializeMemberRemoval(actor: OrganizationActor): Promise<void>;
  assertCanDeleteAccount(userId: string): Promise<void>;
  releaseMemberships(userId: string): Promise<void>;
  refusalOf(error: unknown): DomainException | undefined;
}

export type OrganizationPolicyFactory = (client: DatabaseQueries) => OrganizationPolicy;

export interface ApiKeyAuthenticator {
  recognizes(candidate: string): boolean;
  authenticate(presentedKey: string): Promise<AuthenticatedApiKey | null>;
}

export interface BetterAuthPolicies {
  readonly session: AuthSessionPolicy;
  readonly organization: OrganizationPolicyFactory;
}

export interface AuthPolicies extends BetterAuthPolicies {
  readonly apiKeys: ApiKeyAuthenticator;
}
