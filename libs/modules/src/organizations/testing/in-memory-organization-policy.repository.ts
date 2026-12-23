import { SYSTEM_ROLES, parseMemberRoles } from '@nestjs-fastify-nx/shared';
import type {
  Membership,
  MembershipKey,
  MembershipReference,
  OrganizationPolicyRepositoryPort,
  RoleReference,
} from '../domain/ports/organization-policy-repository.port';

interface SeededMember extends MembershipKey {
  readonly role: string;
  readonly suspended?: boolean;
}

interface SeededRole {
  readonly organizationId: string;
  readonly name: string;
  readonly permission: string;
}

export class InMemoryOrganizationPolicyRepository implements OrganizationPolicyRepositoryPort {
  members: SeededMember[] = [];
  roles: SeededRole[] = [];
  rolesOfPendingInvitations: string[] = [];

  private memberOf({ organizationId, userId }: MembershipKey): SeededMember | undefined {
    return this.members.find(
      (member) => member.organizationId === organizationId && member.userId === userId,
    );
  }

  private rolesNamed(organizationId: string, names: readonly string[]): SeededRole[] {
    return this.roles.filter(
      (role) => role.organizationId === organizationId && names.includes(role.name),
    );
  }

  findMemberRole(key: MembershipKey): Promise<string | null> {
    return Promise.resolve(this.memberOf(key)?.role ?? null);
  }

  findActiveMemberRole(key: MembershipKey): Promise<string | null> {
    const member = this.memberOf(key);
    return Promise.resolve(member && !member.suspended ? member.role : null);
  }

  findMembership({
    userId,
    organizationId,
    organizationSlug,
  }: MembershipReference): Promise<Membership | null> {
    const key = { userId, organizationId: organizationSlug ?? organizationId ?? '' };
    return Promise.resolve(this.memberOf(key) ?? null);
  }

  findRolePermissions(organizationId: string, names: readonly string[]): Promise<string[]> {
    const roles = this.rolesNamed(organizationId, names);
    return Promise.resolve(roles.map(({ permission }) => permission));
  }

  countRoles(organizationId: string, names: readonly string[]): Promise<number> {
    return Promise.resolve(this.rolesNamed(organizationId, names).length);
  }

  lockInvitation(): Promise<void> {
    return Promise.resolve();
  }

  lockRole(organizationId: string, { name }: RoleReference): Promise<string | null> {
    const [role] = this.rolesNamed(organizationId, name ? [name] : []);
    return Promise.resolve(role?.name ?? null);
  }

  lockAndCountRoles(organizationId: string): Promise<number> {
    const roles = this.roles.filter((role) => role.organizationId === organizationId);
    return Promise.resolve(roles.length);
  }

  lockMemberRemoval(): Promise<void> {
    return Promise.resolve();
  }

  hasPendingInvitation(_organizationId: string, role: string): Promise<boolean> {
    return Promise.resolve(this.rolesOfPendingInvitations.includes(role));
  }

  isLastOwnerOfOthers(userId: string): Promise<boolean> {
    const isOwner = ({ role }: SeededMember) => parseMemberRoles(role).includes(SYSTEM_ROLES.OWNER);
    const strands = this.members
      .filter((member) => member.userId === userId && isOwner(member))
      .map(({ organizationId }) => this.members.filter((m) => m.organizationId === organizationId))
      .map((members) => members.filter((member) => member.userId !== userId))
      .some((others) => others.length > 0 && !others.some(isOwner));
    return Promise.resolve(strands);
  }

  deleteMemberships(userId: string): Promise<void> {
    this.members = this.members.filter((member) => member.userId !== userId);
    return Promise.resolve();
  }

  isOwnerRequiredViolation(): boolean {
    return false;
  }
}
