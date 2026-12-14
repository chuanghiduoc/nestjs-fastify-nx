import { describe, expect, it, vi } from 'vitest';
import type { EventPublisherPort } from '@nestjs-fastify-nx/core';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { FeatureFlag } from '../../domain/entities/feature-flag.entity';
import type { FeatureFlagRepositoryPort } from '../../domain/ports/feature-flag-repository.port';
import {
  UpdateFeatureFlagCommand,
  UpdateFeatureFlagHandler,
  type UpdateFeatureFlagInput,
} from './update-feature-flag';

const ORGANIZATION_ID = '019dd1a5-9235-70db-8d57-540a00000001';

function setup() {
  const flag = FeatureFlag.create({
    organizationId: ORGANIZATION_ID,
    key: 'checkout.v2',
    description: 'New checkout',
    enabled: true,
    rolloutPercentage: 50,
  });
  const update = vi.fn().mockResolvedValue('updated');
  const publish = vi.fn().mockResolvedValue(undefined);
  const handler = new UpdateFeatureFlagHandler(
    { findById: async () => flag, update } as unknown as FeatureFlagRepositoryPort,
    { transaction: (fn: () => Promise<unknown>) => fn() } as unknown as PrismaService,
    { publish } as unknown as EventPublisherPort,
  );
  const execute = (changes: Partial<UpdateFeatureFlagInput>) =>
    handler.execute(
      new UpdateFeatureFlagCommand({
        organizationId: ORGANIZATION_ID,
        userId: 'user-1',
        id: flag.id,
        ...changes,
      }),
    );
  return { flag, update, publish, execute };
}

describe('UpdateFeatureFlagHandler', () => {
  it.each([
    { kind: 'an empty patch', changes: {} },
    {
      kind: 'a patch that repeats the stored values',
      changes: { description: 'New checkout', enabled: true, rolloutPercentage: 50 },
    },
  ])('writes nothing and publishes nothing for $kind', async ({ changes }) => {
    const { flag, update, publish, execute } = setup();

    const result = await execute(changes);

    expect(result.updatedAt).toEqual(flag.updatedAt);
    expect(update).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('writes and publishes a real change', async () => {
    const { update, publish, execute } = setup();

    const result = await execute({ description: null });

    expect(result.description).toBeNull();
    expect(update).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledOnce();
  });
});
