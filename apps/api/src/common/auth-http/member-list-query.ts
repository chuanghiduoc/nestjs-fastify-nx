import { z } from 'zod';
import type { ValidationErrorItemDto } from '@nestjs-fastify-nx/contracts';
import { RULES, findSchemaErrors } from './auth-input-errors';

const EARLIEST_TIME = new Date('0001-01-01T00:00:00.000Z');
const LATEST_TIME = new Date('9999-12-31T23:59:59.999Z');

const id = z.guid(RULES.isUuid);
const storableTime = z.coerce
  .date<string>(RULES.isDate)
  .min(EARLIEST_TIME, RULES.isDate)
  .max(LATEST_TIME, RULES.isDate);
const FIELD_VALUES = {
  id,
  userId: id,
  organizationId: id,
  role: z.string(RULES.isString),
  createdAt: z.iso.datetime({ offset: true, error: RULES.isDate }).pipe(storableTime),
};

const LIST_OPERATORS = ['in', 'not_in'];
const TEXT_OPERATORS = ['contains', 'starts_with', 'ends_with'];

const field = z.enum(z.keyof(z.object(FIELD_VALUES)).options, RULES.isEnum);
const optionalField = z.union([field, z.literal('')], RULES.isEnum).optional();
const wholeNumber = z.coerce.number(RULES.min).int(RULES.min).nonnegative(RULES.min).optional();

const MEMBER_LIST = z.looseObject({
  sortBy: optionalField,
  filterField: optionalField,
  limit: wholeNumber,
  offset: wholeNumber,
});

function filterOn(filteredField: z.infer<typeof field>, operator: unknown): z.ZodType {
  const value = FIELD_VALUES[filteredField];
  const refusedOperators = filteredField === 'role' ? [] : TEXT_OPERATORS;
  return z.object({
    filterOperator: z
      .unknown()
      .refine((name) => !refusedOperators.includes(String(name)), RULES.isEnum)
      .optional(),
    filterValue: LIST_OPERATORS.includes(String(operator))
      ? z.array(value, RULES.isArray)
      : value.optional(),
  });
}

export function findMemberListErrors(query: unknown): ValidationErrorItemDto[] {
  const errors = findSchemaErrors(MEMBER_LIST, query);
  if (errors.length > 0) return errors;
  const { filterField, filterOperator } = MEMBER_LIST.parse(query);
  return filterField ? findSchemaErrors(filterOn(filterField, filterOperator), query) : [];
}
