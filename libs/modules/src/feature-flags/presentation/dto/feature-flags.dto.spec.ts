import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateFeatureFlagDto, UpdateFeatureFlagDto } from './feature-flags.dto';

describe.each([
  { name: 'CreateFeatureFlagDto', Dto: CreateFeatureFlagDto, body: { key: 'checkout.test' } },
  { name: 'UpdateFeatureFlagDto', Dto: UpdateFeatureFlagDto, body: {} },
])('$name JSON fields', ({ Dto, body }) => {
  const invalidFields = (values: Record<string, unknown>) =>
    validateSync(plainToInstance(Dto, { ...body, ...values }), { whitelist: true }).map(
      (error) => error.property,
    );

  it.each([[false], [true], [''], ['25'], [null], [[]], [1.5], [-1], [101]])(
    'rejects %j instead of coercing it to a rollout percentage',
    (value) => {
      expect(invalidFields({ rolloutPercentage: value })).toEqual(['rolloutPercentage']);
    },
  );

  it.each([null, 'false', 0])('rejects %j instead of treating it as a switch', (value) => {
    expect(invalidFields({ enabled: value })).toEqual(['enabled']);
  });

  it('accepts omission, explicit numeric boundaries, a boolean switch, and a nullable description', () => {
    expect(invalidFields({})).toEqual([]);
    for (const value of [0, 100]) {
      expect(
        invalidFields({ rolloutPercentage: value, enabled: false, description: null }),
      ).toEqual([]);
    }
  });
});
