export interface MembershipKey {
  readonly organizationId: string;
  readonly userId: string;
}

export interface MembershipReference {
  readonly userId: string;
  readonly organizationId?: string;
  readonly organizationSlug?: string;
}

export interface Membership {
  readonly organizationId: string;
  readonly role: string;
}

export type MemberReference = { readonly id: string } | { readonly email: string };

export interface LockedMember {
  readonly userId: string;
  readonly role: string;
}

export interface RoleReference {
  readonly id?: string;
  readonly name?: string;
}

export interface StoredRolePermissions {
  readonly role: string;
  readonly permission: string;
}

export interface InvitationLock {
  readonly organizationId: string;
  readonly email: string;
  readonly roles: readonly string[];
}

export interface OrganizationPolicyRepositoryPort {
  findMemberRole(member: MembershipKey): Promise<string | null>;
  findActiveMemberRole(member: MembershipKey): Promise<string | null>;
  findMembership(reference: MembershipReference): Promise<Membership | null>;
  findRolePermissions(
    organizationId: string,
    roles: readonly string[],
  ): Promise<StoredRolePermissions[]>;
  countRoles(organizationId: string, roles: readonly string[]): Promise<number>;
  lockInvitation(invitation: InvitationLock): Promise<void>;
  lockMember(organizationId: string, reference: MemberReference): Promise<LockedMember | null>;
  lockRole(organizationId: string, reference: RoleReference): Promise<string | null>;
  lockAndCountRoles(organizationId: string): Promise<number>;
  lockMemberRemoval(organizationId: string): Promise<void>;
  hasPendingInvitation(organizationId: string, role: string): Promise<boolean>;
  isLastOwnerOfOthers(userId: string): Promise<boolean>;
  deleteMemberships(userId: string): Promise<void>;
  isOwnerRequiredViolation(error: unknown): boolean;
}
