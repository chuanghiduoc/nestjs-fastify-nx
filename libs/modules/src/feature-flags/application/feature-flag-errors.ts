import { DomainException } from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS, fieldProblem } from '@nestjs-fastify-nx/contracts';

export const featureFlagNotFound = () =>
  new DomainException(
    fieldProblem({
      kind: 'not_found',
      code: ERROR_CODES.FEATURE_FLAG_NOT_FOUND,
      messageKey: I18N_KEYS.errors.feature_flags.not_found,
      path: 'id',
      message: 'Feature flag not found',
    }),
  );

export const featureFlagChangedConcurrently = () =>
  new DomainException(
    fieldProblem({
      kind: 'conflict',
      code: ERROR_CODES.CONFLICT,
      messageKey: I18N_KEYS.errors.feature_flags.changed_concurrently,
      path: 'id',
      message: 'The feature flag changed while this request was applying an update',
      permanent: false,
    }),
  );

export const featureFlagLimitReached = () =>
  new DomainException(
    fieldProblem({
      kind: 'conflict',
      code: ERROR_CODES.FEATURE_FLAG_LIMIT_REACHED,
      messageKey: I18N_KEYS.errors.feature_flags.limit_reached,
      path: 'key',
      message: 'The organization already has the maximum number of feature flags',
    }),
  );

export const featureFlagKeyTaken = () =>
  new DomainException(
    fieldProblem({
      kind: 'conflict',
      code: ERROR_CODES.FEATURE_FLAG_KEY_TAKEN,
      messageKey: I18N_KEYS.errors.feature_flags.key_taken,
      path: 'key',
      message: 'A feature flag with this key already exists in the organization',
    }),
  );
