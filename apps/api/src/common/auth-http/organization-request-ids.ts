import { z } from 'zod';
import type { ValidationErrorItemDto } from '@nestjs-fastify-nx/contracts';
import { RULES, findSchemaErrors } from './auth-input-errors';

const id = z.guid(RULES.isUuid);
const optionalId = id.nullish();
const idOrEmail = z.union([id, z.string().includes('@')], RULES.isUuid);
const idOrIds = z.union([id, z.array(id)], RULES.isUuid);
const membersLimit = z.coerce.number(RULES.min).int(RULES.min).nonnegative(RULES.min).nullish();

const ORGANIZATION_REQUEST = z
  .looseObject(
    {
      id: optionalId,
      invitationId: optionalId,
      memberId: optionalId,
      memberIdOrEmail: idOrEmail.nullish(),
      organizationId: optionalId,
      roleId: optionalId,
      teamId: idOrIds.nullish(),
      userId: optionalId,
      membersLimit,
      data: z.looseObject({ organizationId: optionalId }, RULES.isObject).nullish(),
    },
    RULES.isObject,
  )
  .nullish();

export function findMalformedIdErrors(input: unknown): ValidationErrorItemDto[] {
  return findSchemaErrors(ORGANIZATION_REQUEST, input);
}
