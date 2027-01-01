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
import type {
  OrganizationPolicyRepositoryPort,
  StoredRolePermissions,
} from '../domain/ports/organization-policy-repository.port';
import {
  callerNotMember,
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

function grantsOf(
  roles: readonly string[],
  stored: readonly StoredRolePermissions[],
): ReadonlySet<string> {
  return new Set([
    ...roles.filter(isSystemRole).flatMap(grantsOfSystemRole),
    ...stored
      .filter(({ role }) => roles.includes(role))
      .flatMap(({ permission }) => grantsOfCustomRole(permission)),
  ]);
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
    const roles = parseMemberRoles(membership.role);
    const held = grantsOf(roles, await this.storedRoles(membership.organizationId, roles));
    if (!permissions.every((permission) => held.has(permission))) throw readNotPermitted();
  }

  async assertCanInvite(actor: OrganizationActor, invitation: InvitationRequest): Promise<void> {
    const actorRoles = await this.rolesOfMember(actor);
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
    await this.assertWithinGrant(actor, member);
    const actorRoles = await this.rolesOfMember(actor);
    if (!(await this.canGrant(actor.organizationId, actorRoles, roles))) throw roleExceedsGrant();
  }

  async assertCanRemoveMember(
    actor: OrganizationActor,
    member: OrganizationMemberReference,
  ): Promise<void> {
    await this.rolesOfMember(actor);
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

  private async rolesOfMember(actor: OrganizationActor): Promise<string[]> {
    const roles = await this.rolesOf(actor);
    if (roles.length === 0) throw callerNotMember();
    return roles;
  }

  private async assertWithinGrant(
    actor: OrganizationActor,
    reference: OrganizationMemberReference,
  ): Promise<void> {
    const rolesBeforeLock = await this.rolesOfMember(actor);
    if (rolesBeforeLock.includes(SYSTEM_ROLES.OWNER)) return;
    const { organizationId, userId } = actor;
    const member = await this.repository.lockMember(organizationId, reference);
    if (member === null || member.userId === userId) return;
    const actorRoles = await this.rolesOfMember(actor);
    if (!(await this.canGrant(organizationId, actorRoles, parseMemberRoles(member.role)))) {
      throw memberExceedsGrant();
    }
  }

  private async lockRoleWithinGrant(
    actor: OrganizationActor,
    reference: OrganizationRoleReference,
  ): Promise<string | null> {
    const { organizationId } = actor;
    await this.rolesOfMember(actor);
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
    const stored = await this.storedRoles(organizationId, [...actorRoles, ...requestedRoles]);
    const held = grantsOf(actorRoles, stored);
    return [...grantsOf(requestedRoles, stored)].every((grant) => held.has(grant));
  }

  private async storedRoles(
    organizationId: string,
    roles: readonly string[],
  ): Promise<StoredRolePermissions[]> {
    const customRoles = customRolesOf(roles);
    if (customRoles.length === 0) return [];
    return this.repository.findRolePermissions(organizationId, customRoles);
  }
}
