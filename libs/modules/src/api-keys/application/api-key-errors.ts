import { DomainException } from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS, fieldProblem } from '@nestjs-fastify-nx/contracts';

export const issuerLeftOrganization = () =>
  new DomainException(
    fieldProblem({
      kind: 'forbidden',
      code: ERROR_CODES.FORBIDDEN,
      messageKey: I18N_KEYS.errors.auth.insufficient_permissions,
      path: 'organizationId',
      message: 'The issuer is no longer a member of the organization',
    }),
  );
