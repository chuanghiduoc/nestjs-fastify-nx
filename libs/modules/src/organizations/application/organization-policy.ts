import type { DomainException } from '@nestjs-fastify-nx/core';
import {
  grantsOfCustomRole,
  grantsOfSystemRole,
  type InvitationRequest,
  type MemberRoleChange,
  type OrganizationActor,
  type OrganizationMemberReference,
  type OrganizationPolicy,
  type OrganizationReader,
  type OrganizationRoleReference,
} from '@nestjs-fastify-nx/infra/auth';
import {
  SYSTEM_ROLES,
  isSystemRole,
  parseMemberRoles,
  type Permission,
} from '@nestjs-fastify-nx/shared';
import { MAX_ROLES_PER_ORGANIZATION } from '../domain/entities/organization-role.entity';
import type { OrganizationPolicyRepositoryPort } from '../domain/ports/organization-policy-repository.port';
import {
  invitationNotGrantable,
  memberExceedsGrant,
  memberRoleNotDefined,
  ownershipNotTransferred,
  readNotPermitted,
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

  async assertCanRead(
    reader: OrganizationReader,
    permissions: readonly Permission[],
  ): Promise<void> {
    if (!reader.organizationId && !reader.organizationSlug) return;
    const membership = await this.repository.findMembership(reader);
    if (!membership) throw readNotPermitted();
    const held = await this.grantsOf(membership.organizationId, parseMemberRoles(membership.role));
    if (!permissions.every((permission) => held.has(permission))) throw readNotPermitted();
  }

  async assertCanInvite(actor: OrganizationActor, invitation: InvitationRequest): Promise<void> {
    const actorRoles = await this.rolesOf(actor);
    if (actorRoles.length === 0) return;
    if (invitation.teamIds.length > 1) throw singleTeamOnly();
    const { organizationId } = actor;
    const { email, roles } = invitation;
    await this.repository.lockInvitation({ organizationId, email, roles });
    if (!(await this.canGrant(organizationId, actorRoles, roles))) throw roleExceedsGrant();
  }

  async assertCanChangeMemberRole(
    actor: OrganizationActor,
    { member, roles }: MemberRoleChange,
  ): Promise<void> {
    if ((await this.rolesOf(actor)).length === 0) return;
    await this.assertWithinGrant(actor, member);
    const actorRoles = await this.rolesOf(actor);
    if (!(await this.canGrant(actor.organizationId, actorRoles, roles))) throw roleExceedsGrant();
  }

  async assertCanRemoveMember(
    actor: OrganizationActor,
    member: OrganizationMemberReference,
  ): Promise<void> {
    if ((await this.rolesOf(actor)).length === 0) return;
    await this.repository.lockMemberRemoval(actor.organizationId);
    await this.assertWithinGrant(actor, member);
  }

  async assertCanCreateRole(actor: OrganizationActor): Promise<void> {
    const actorRoles = await this.rolesOf(actor);
    if (actorRoles.length === 0) return;
    const defined = await this.repository.lockAndCountRoles(actor.organizationId);
    if (defined >= MAX_ROLES_PER_ORGANIZATION) throw roleLimitReached();
  }

  async assertCanUpdateRole(
    actor: OrganizationActor,
    reference: OrganizationRoleReference,
  ): Promise<void> {
    await this.lockRoleWithinGrant(actor, reference);
  }

  async assertCanRetireRole(
    actor: OrganizationActor,
    reference: OrganizationRoleReference,
  ): Promise<void> {
    const role = await this.lockRoleWithinGrant(actor, reference);
    if (role === null) return;
    if (await this.repository.hasPendingInvitation(actor.organizationId, role)) {
      throw roleNamedByInvitation();
    }
  }

  async assertHoldsRole(actor: OrganizationActor, role: string): Promise<void> {
    const actorRoles = await this.rolesOf(actor);
    if (!(await this.canGrant(actor.organizationId, actorRoles, [role]))) throw roleExceedsGrant();
  }

  async assertCanAcceptInvitation(inviter: OrganizationActor, rawRole: string): Promise<void> {
    const { organizationId } = inviter;
    const roles = parseMemberRoles(rawRole);
    await this.assertRolesDefined(organizationId, customRolesOf(roles));
    const inviterRole = await this.repository.findActiveMemberRole(inviter);
    if (inviterRole === null) throw invitationNotGrantable();
    if (!(await this.canGrant(organizationId, parseMemberRoles(inviterRole), roles))) {
      throw invitationNotGrantable();
    }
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

  private async assertWithinGrant(
    actor: OrganizationActor,
    reference: OrganizationMemberReference,
  ): Promise<void> {
    const rolesBeforeLock = await this.rolesOf(actor);
    if (rolesBeforeLock.length === 0 || rolesBeforeLock.includes(SYSTEM_ROLES.OWNER)) return;
    const { organizationId, userId } = actor;
    const member = await this.repository.lockMember(organizationId, reference);
    if (member === null || member.userId === userId) return;
    const actorRoles = await this.rolesOf(actor);
    if (!(await this.canGrant(organizationId, actorRoles, parseMemberRoles(member.role)))) {
      throw memberExceedsGrant();
    }
  }

  private async lockRoleWithinGrant(
    actor: OrganizationActor,
    reference: OrganizationRoleReference,
  ): Promise<string | null> {
    const { organizationId } = actor;
    const actorRoles = await this.rolesOf(actor);
    if (actorRoles.length === 0) return null;
    const role = await this.repository.lockRole(organizationId, reference);
    if (role === null) return null;
    await this.assertHoldsRole(actor, role);
    return role;
  }

  private async assertRolesDefined(
    organizationId: string,
    customRoles: readonly string[],
  ): Promise<void> {
    if (customRoles.length === 0) return;
    const defined = await this.repository.countRoles(organizationId, customRoles);
    if (defined !== customRoles.length) throw memberRoleNotDefined();
  }

  private async canGrant(
    organizationId: string,
    actorRoles: readonly string[],
    requestedRoles: readonly string[],
  ): Promise<boolean> {
    if (actorRoles.includes(SYSTEM_ROLES.OWNER)) return true;
    const held = await this.grantsOf(organizationId, actorRoles);
    const requested = await this.grantsOf(organizationId, requestedRoles);
    return [...requested].every((grant) => held.has(grant));
  }

  private async grantsOf(
    organizationId: string,
    roles: readonly string[],
  ): Promise<ReadonlySet<string>> {
    const customRoles = customRolesOf(roles);
    const custom =
      customRoles.length > 0
        ? await this.repository.findRolePermissions(organizationId, customRoles)
        : [];
    return new Set([
      ...roles.filter(isSystemRole).flatMap(grantsOfSystemRole),
      ...custom.flatMap(grantsOfCustomRole),
    ]);
  }
}
