export const ORGANIZATION_MEMBERSHIP_PORT = Symbol('ORGANIZATION_MEMBERSHIP_PORT');

export interface OrganizationMembershipPort {
  holdMembership(organizationId: string, userId: string): Promise<boolean>;
}
