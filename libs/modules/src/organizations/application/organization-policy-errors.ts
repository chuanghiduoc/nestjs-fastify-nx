import { DomainException } from '@nestjs-fastify-nx/core';
import {
  ERROR_CODES,
  fieldProblem,
  I18N_KEYS,
  type FieldProblemInput,
} from '@nestjs-fastify-nx/contracts';

const refuse = (problem: FieldProblemInput) => new DomainException(fieldProblem(problem));

export const roleExceedsGrant = () =>
  refuse({
    kind: 'forbidden',
    code: ERROR_CODES.ORGANIZATION_ROLE_EXCEEDS_GRANT,
    messageKey: I18N_KEYS.errors.organizations.role_exceeds_grant,
    path: 'role',
    message: 'The role includes a permission that you do not hold',
  });

export const memberExceedsGrant = () =>
  refuse({
    kind: 'forbidden',
    code: ERROR_CODES.ORGANIZATION_ROLE_EXCEEDS_GRANT,
    messageKey: I18N_KEYS.errors.organizations.member_exceeds_grant,
    path: 'memberId',
    message: 'The member has a permission that you do not hold',
  });

export const callerNotMember = () =>
  refuse({
    kind: 'forbidden',
    code: ERROR_CODES.FORBIDDEN,
    messageKey: I18N_KEYS.errors.auth.insufficient_permissions,
    path: 'organizationId',
    message: 'You are not a member of this organization',
  });

export const readNotPermitted = () =>
  refuse({
    kind: 'forbidden',
    code: ERROR_CODES.FORBIDDEN,
    messageKey: I18N_KEYS.errors.auth.insufficient_permissions,
    path: 'permission',
    message: 'Your role does not include the permission to read this resource',
  });

export const invitationNotGrantable = () =>
  refuse({
    kind: 'forbidden',
    code: ERROR_CODES.INVITATION_NOT_GRANTABLE,
    messageKey: I18N_KEYS.errors.organizations.invitation_not_grantable,
    path: 'invitationId',
    message: 'The person who invited you can no longer give this role. Ask for a new invitation.',
  });

export const singleTeamOnly = () =>
  refuse({
    kind: 'validation',
    code: ERROR_CODES.INVITATION_SINGLE_TEAM_ONLY,
    messageKey: I18N_KEYS.errors.organizations.invitation_single_team_only,
    path: 'teamId',
    message: 'An invitation accepts one team',
  });

export const roleNamedByInvitation = () =>
  refuse({
    kind: 'conflict',
    code: ERROR_CODES.ORGANIZATION_ROLE_IN_USE,
    messageKey: I18N_KEYS.errors.organizations.role_in_use,
    path: 'roleName',
    message: 'A pending invitation still names this role',
  });

export const memberRoleNotDefined = () =>
  refuse({
    kind: 'not_found',
    code: ERROR_CODES.ORGANIZATION_ROLE_NOT_FOUND,
    messageKey: I18N_KEYS.errors.organizations.member_role_not_defined,
    path: 'role',
    message: 'A role in this membership is no longer defined in the organization',
  });

export const ownershipNotTransferred = () =>
  refuse({
    kind: 'conflict',
    code: ERROR_CODES.ORGANIZATION_OWNER_REQUIRED,
    messageKey: I18N_KEYS.errors.organizations.owner_required,
    path: 'userId',
    message:
      'Transfer ownership of every organization that still has other members before deleting this account',
  });
