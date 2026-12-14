import { Transform } from 'class-transformer';

export function QueryBoolean(): PropertyDecorator {
  return Transform(({ value }): unknown => {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return value;
  });
}
