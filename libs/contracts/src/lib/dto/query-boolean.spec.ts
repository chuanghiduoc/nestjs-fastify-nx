import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { IsBoolean, IsOptional, validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { QueryBoolean } from './query-boolean';

class FilterDto {
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  flag?: boolean;
}

function parse(flag: unknown): { value: unknown; errors: number } {
  const dto = plainToInstance(FilterDto, { flag });
  return { value: dto.flag, errors: validateSync(dto).length };
}

describe('QueryBoolean', () => {
  it('reads the two query literals', () => {
    expect(parse('true')).toEqual({ value: true, errors: 0 });
    expect(parse('false')).toEqual({ value: false, errors: 0 });
  });

  it.each(['ture', '1', ''])('leaves %j for validation to reject', (flag) => {
    expect(parse(flag)).toEqual({ value: flag, errors: 1 });
  });

  it('leaves an absent value absent', () => {
    expect(parse(undefined)).toEqual({ value: undefined, errors: 0 });
  });
});
