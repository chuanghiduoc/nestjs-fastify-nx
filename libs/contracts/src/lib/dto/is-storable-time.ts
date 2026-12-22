import { applyDecorators } from '@nestjs/common';
import { IsDate, MaxDate, MinDate } from 'class-validator';
import { EARLIEST_STORABLE_TIME, LATEST_STORABLE_TIME } from '@nestjs-fastify-nx/shared';

export function IsStorableTime(): PropertyDecorator {
  return applyDecorators(IsDate(), MinDate(EARLIEST_STORABLE_TIME), MaxDate(LATEST_STORABLE_TIME));
}
