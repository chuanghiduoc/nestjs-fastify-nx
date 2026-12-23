import { beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import {
  PERMISSIONS,
  SYSTEM_ROLES,
  generateId,
  groupPermissionsByResource,
  type Permission,
} from '@nestjs-fastify-nx/shared';
import { MAX_ROLES_PER_ORGANIZATION } from '../domain/entities/organization-role.entity';
import { InMemoryOrganizationPolicyRepository } from '../testing/in-memory-organization-policy.repository';
import { MembershipOrganizationPolicy } from './organization-policy';

const organizationId = generateId();
const actor = { organizationId, userId: generateId() };
const inviteOf = (...roles: string[]) => ({ email: 'guest@example.com', roles, teamIds: [] });

describe('MembershipOrganizationPolicy', () => {
  let repository: InMemoryOrganizationPolicyRepository;
  let policy: MembershipOrganizationPolicy;

  beforeEach(() => {
    repository = new InMemoryOrganizationPolicyRepository();
    policy = new MembershipOrganizationPolicy(repository);
  });

  function actAs(role: string, options: { suspended?: boolean } = {}): void {
    repository.members = [{ ...actor, role, ...options }];
  }

  function defineRole(name: string, ...permissions: Permission[]): void {
    const permission = JSON.stringify(groupPermissionsByResource(permissions));
    repository.roles.push({ organizationId, name, permission });
  }

  it('adds the permissions of all roles of a member', async () => {
    defineRole('people', PERMISSIONS.MEMBER_READ);
    defineRole('groups', PERMISSIONS.TEAM_READ);
    actAs('people,groups');

    await expect(
      policy.assertCanRead(actor, [PERMISSIONS.MEMBER_READ, PERMISSIONS.TEAM_READ]),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['a member whose role lacks one of the permissions', 'people'],
    ['a member whose role is not defined', 'removed'],
  ])('refuses a read to %s', async (_case, role) => {
    defineRole('people', PERMISSIONS.MEMBER_READ);
    actAs(role);

    await expect(
      policy.assertCanRead(actor, [PERMISSIONS.MEMBER_READ, PERMISSIONS.TEAM_READ]),
    ).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });
  });

  it('refuses a read to a person who is not a member', async () => {
    await expect(policy.assertCanRead(actor, [])).rejects.toMatchObject({
      code: ERROR_CODES.FORBIDDEN,
    });
  });

  it('accepts an invitation while the inviter can still give its role', async () => {
    actAs(SYSTEM_ROLES.ADMIN);

    await expect(
      policy.assertCanAcceptInvitation(actor, SYSTEM_ROLES.MEMBER),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['left', undefined],
    ['is suspended', { role: SYSTEM_ROLES.OWNER, suspended: true }],
    ['lost the permissions of the role', { role: SYSTEM_ROLES.MEMBER }],
  ])('refuses an invitation whose inviter %s', async (_case, inviter) => {
    if (inviter) repository.members = [{ ...actor, ...inviter }];

    await expect(policy.assertCanAcceptInvitation(actor, SYSTEM_ROLES.ADMIN)).rejects.toMatchObject(
      { code: ERROR_CODES.INVITATION_NOT_GRANTABLE },
    );
  });

  it('refuses each way to give a role above the grants of the caller', async () => {
    actAs(SYSTEM_ROLES.ADMIN);
    const refusal = { code: ERROR_CODES.ORGANIZATION_ROLE_EXCEEDS_GRANT };

    await expect(policy.assertCanInvite(actor, inviteOf(SYSTEM_ROLES.OWNER))).rejects.toMatchObject(
      refusal,
    );
    await expect(policy.assertCanAssignRoles(actor, [SYSTEM_ROLES.OWNER])).rejects.toMatchObject(
      refusal,
    );
  });

  it('refuses a role above the limit of the organization', async () => {
    actAs(SYSTEM_ROLES.OWNER);
    const names = Array.from({ length: MAX_ROLES_PER_ORGANIZATION }, (_, index) => `role-${index}`);
    names.slice(1).forEach((name) => defineRole(name));
    await expect(policy.assertCanCreateRole(actor)).resolves.toBeUndefined();

    defineRole('role-0');

    await expect(policy.assertCanCreateRole(actor)).rejects.toMatchObject({
      code: ERROR_CODES.ORGANIZATION_ROLE_LIMIT_REACHED,
    });
  });

  it('retires a role only when no pending invitation names it', async () => {
    actAs(SYSTEM_ROLES.OWNER);
    defineRole('auditor');
    defineRole('unused');
    repository.rolesOfPendingInvitations = ['auditor'];

    await expect(policy.assertCanRetireRole(actor, { name: 'unused' })).resolves.toBeUndefined();
    await expect(policy.assertCanRetireRole(actor, { name: 'auditor' })).rejects.toMatchObject({
      code: ERROR_CODES.ORGANIZATION_ROLE_IN_USE,
    });
  });
});
