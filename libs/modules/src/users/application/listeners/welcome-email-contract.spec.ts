import { describe, expect, it, vi } from 'vitest';
import type { Queue } from 'bullmq';
import {
  DOMAIN_EVENTS,
  emailNotificationPayloadSchema,
  generateId,
} from '@nestjs-fastify-nx/shared';
import { UserRegisteredListener } from './user-registered.listener';

describe('the welcome email job', () => {
  it('matches the contract that the worker enforces', async () => {
    const add = vi.fn().mockResolvedValue({ id: 'job-1' });
    const listener = new UserRegisteredListener({ add } as unknown as Queue);

    await listener.handle({
      eventId: generateId(),
      eventType: DOMAIN_EVENTS.USERS_REGISTERED,
      aggregateId: generateId(),
      occurredAt: new Date(),
      payload: { email: 'bob@example.com' },
    });

    const parsed = emailNotificationPayloadSchema.safeParse(add.mock.calls[0][1]);
    expect(parsed.error?.issues ?? []).toEqual([]);
  });
});
