import { DomainException } from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS, fieldProblem } from '@nestjs-fastify-nx/contracts';

export const userNotFound = () =>
  new DomainException(
    fieldProblem({
      kind: 'not_found',
      code: ERROR_CODES.USER_NOT_FOUND,
      violationCode: 'not_found',
      messageKey: I18N_KEYS.errors.users.not_found,
      path: 'userId',
      message: 'User not found',
    }),
  );

export const selfBanRefused = () =>
  new DomainException(
    fieldProblem({
      kind: 'forbidden',
      code: ERROR_CODES.USER_SELF_BAN,
      messageKey: I18N_KEYS.errors.users.self_ban,
      path: 'id',
      message: 'You cannot ban yourself',
    }),
  );

export const notActiveAdmin = () =>
  new DomainException(
    fieldProblem({
      kind: 'forbidden',
      code: ERROR_CODES.FORBIDDEN,
      messageKey: I18N_KEYS.errors.auth.insufficient_permissions,
      path: 'session.userId',
      message: 'Insufficient permissions',
    }),
  );
