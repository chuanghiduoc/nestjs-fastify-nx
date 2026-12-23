import { z } from 'zod';
import type { ValidationErrorItemDto } from '@nestjs-fastify-nx/contracts';
import { RULES, findSchemaErrors } from './auth-input-errors';

const text = (max: number) =>
  z
    .unknown()
    .refine((value) => typeof value !== 'string' || value.length <= max, RULES.maxLength)
    .optional();

const FIELDS = {
  email: text(320),
  newEmail: text(320),
  name: text(200),
  slug: text(100),
  role: text(500),
  roleName: text(500),
  image: text(2_048),
  logo: text(2_048),
};

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

const AUTH_BODY = z.looseObject({
  ...FIELDS,
  data: z.preprocess(
    (value) => (isObject(value) ? value : undefined),
    z.looseObject(FIELDS).optional(),
  ),
});

export function findTextLengthErrors(input: unknown): ValidationErrorItemDto[] {
  return isObject(input) ? findSchemaErrors(AUTH_BODY, input) : [];
}
