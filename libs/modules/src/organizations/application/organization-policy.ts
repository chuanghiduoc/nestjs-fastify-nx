import type { DomainException } from '@nestjs-fastify-nx/core';
import {
  grantsOfCustomRole,
  grantsOfSystemRole,
  type InvitationRequest,
  type OrganizationActor,
  type OrganizationPolicy,
  type OrganizationRoleReference,
} from '@nestjs-fastify-nx/infra/auth';
import { SYSTEM_ROLES, isSystemRole, parseMemberRoles } from '@nestjs-fastify-nx/shared';
import { MAX_ROLES_PER_ORGANIZATION } from '../domain/entities/organization-role.entity';
import type { OrganizationPolicyRepositoryPort } from '../domain/ports/organization-policy-repository.port';
import {
  memberRoleNotDefined,
  ownershipNotTransferred,
  roleExceedsGrant,
  roleNamedByInvitation,
  singleTeamOnly,
} from './organization-policy-errors';
import { roleLimitReached } from './organization-errors';

function customRolesOf(roles: readonly string[]): string[] {
  return roles.filter((role) => !isSystemRole(role));
}

export class MembershipOrganizationPolicy implements OrganizationPolicy {
  constructor(private readonly repository: OrganizationPolicyRepositoryPort) {}

  async assertCanInvite(actor: OrganizationActor, invitation: InvitationRequest): Promise<void> {
    const actorRoles = await this.rolesOf(actor);
    if (actorRoles.length === 0) return;
    if (invitation.teamIds.length > 1) throw singleTeamOnly();
    const { organizationId } = actor;
    const { email, roles } = invitation;
    await this.repository.lockInvitation({ organizationId, email, roles });
    await this.assertGrantable(organizationId, actorRoles, roles);
  }

  async assertCanAssignRoles(actor: OrganizationActor, roles: readonly string[]): Promise<void> {
    const actorRoles = await this.rolesOf(actor);
    if (actorRoles.length === 0) return;
    await this.assertGrantable(actor.organizationId, actorRoles, roles);
  }

  async assertCanCreateRole(actor: OrganizationActor): Promise<void> {
    const actorRoles = await this.rolesOf(actor);
    if (actorRoles.length === 0) return;
    const defined = await this.repository.lockAndCountRoles(actor.organizationId);
    if (defined >= MAX_ROLES_PER_ORGANIZATION) throw roleLimitReached();
  }

  async assertCanRetireRole(
    actor: OrganizationActor,
    reference: OrganizationRoleReference,
  ): Promise<void> {
    const actorRoles = await this.rolesOf(actor);
    if (actorRoles.length === 0) return;
    const role = await this.repository.lockRole(actor.organizationId, reference);
    if (role === null) return;
    if (await this.repository.hasPendingInvitation(actor.organizationId, role)) {
      throw roleNamedByInvitation();
    }
  }

  async assertRolesDefined(organizationId: string, rawRole: string): Promise<void> {
    const roles = customRolesOf(parseMemberRoles(rawRole));
    if (roles.length === 0) return;
    const defined = await this.repository.countRoles(organizationId, roles);
    if (defined !== roles.length) throw memberRoleNotDefined();
  }

  async serializeMemberRemoval(actor: OrganizationActor): Promise<void> {
    const actorRoles = await this.rolesOf(actor);
    if (actorRoles.length === 0) return;
    await this.repository.lockMemberRemoval(actor.organizationId);
  }

  async assertCanDeleteAccount(userId: string): Promise<void> {
    if (await this.repository.isLastOwnerOfOthers(userId)) throw ownershipNotTransferred();
  }

  async releaseMemberships(userId: string): Promise<void> {
    try {
      await this.repository.deleteMemberships(userId);
    } catch (error) {
      throw this.refusalOf(error) ?? error;
    }
  }

  refusalOf(error: unknown): DomainException | undefined {
    return this.repository.isOwnerRequiredViolation(error) ? ownershipNotTransferred() : undefined;
  }

  private async rolesOf(actor: OrganizationActor): Promise<string[]> {
    return parseMemberRoles((await this.repository.findMemberRole(actor)) ?? '');
  }

  private async assertGrantable(
    organizationId: string,
    actorRoles: readonly string[],
    requestedRoles: readonly string[],
  ): Promise<void> {
    if (actorRoles.includes(SYSTEM_ROLES.OWNER)) return;
    const held = await this.grantsOf(organizationId, actorRoles);
    const requested = await this.grantsOf(organizationId, requestedRoles);
    if (![...requested].every((grant) => held.has(grant))) throw roleExceedsGrant();
  }

  private async grantsOf(
    organizationId: string,
    roles: readonly string[],
  ): Promise<ReadonlySet<string>> {
    const custom = await this.repository.findRolePermissions(organizationId, customRolesOf(roles));
    return new Set([
      ...roles.filter(isSystemRole).flatMap(grantsOfSystemRole),
      ...custom.flatMap(grantsOfCustomRole),
    ]);
  }
}
