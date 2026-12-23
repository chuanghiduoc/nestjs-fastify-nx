import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { isISO8601, isRFC3339 } from 'class-validator';
import { IsStorableTime } from './is-storable-time';

function isInstant(value: unknown): value is string {
  return isRFC3339(value) && isISO8601(value, { strict: true });
}

export function IsoInstant(): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => (isInstant(value) ? new Date(value) : value)),
    IsStorableTime(),
  );
}
