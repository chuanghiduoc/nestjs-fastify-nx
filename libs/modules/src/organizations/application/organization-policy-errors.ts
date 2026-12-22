import { DomainException, type DomainErrorKind } from '@nestjs-fastify-nx/core';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';

interface Refusal {
  readonly kind: DomainErrorKind;
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

function refuse({ kind, code, path, message }: Refusal): DomainException {
  return new DomainException({ kind, code, violations: [{ path, code, message }] });
}

export const roleExceedsGrant = () =>
  refuse({
    kind: 'forbidden',
    code: ERROR_CODES.ORGANIZATION_ROLE_EXCEEDS_GRANT,
    path: 'role',
    message: 'The role includes a permission that you do not hold',
  });

export const singleTeamOnly = () =>
  refuse({
    kind: 'validation',
    code: ERROR_CODES.INVITATION_SINGLE_TEAM_ONLY,
    path: 'teamId',
    message: 'An invitation accepts one team',
  });

export const roleNamedByInvitation = () =>
  refuse({
    kind: 'conflict',
    code: ERROR_CODES.ORGANIZATION_ROLE_IN_USE,
    path: 'roleName',
    message: 'A pending invitation still names this role',
  });

export const memberRoleNotDefined = () =>
  refuse({
    kind: 'not_found',
    code: ERROR_CODES.ORGANIZATION_ROLE_NOT_FOUND,
    path: 'role',
    message: 'A role in this membership is no longer defined in the organization',
  });

export const ownershipNotTransferred = () =>
  refuse({
    kind: 'conflict',
    code: ERROR_CODES.ORGANIZATION_OWNER_REQUIRED,
    path: 'userId',
    message:
      'Transfer ownership of every organization that still has other members before deleting this account',
  });
