import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { DomainEvent, EventPublisherPort } from '@nestjs-fastify-nx/core';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';

function isRejected(outcome: PromiseSettledResult<unknown>): outcome is PromiseRejectedResult {
  return outcome.status === 'rejected';
}

@Injectable()
export class EventBusService implements EventPublisherPort {
  constructor(
    private readonly emitter: EventEmitter2,
    private readonly prisma: PrismaService,
  ) {}

  async publish(event: DomainEvent): Promise<void> {
    const listeners = this.emitter.listeners(event.eventType);
    if (listeners.length === 0) {
      throw new Error(`No listener registered for domain event "${event.eventType}"`);
    }
    const dispatch = (): Promise<PromiseSettledResult<unknown>[]> =>
      Promise.allSettled(
        listeners.map((listener) =>
          Promise.resolve().then(() => listener.call(this.emitter, event)),
        ),
      );
    const outcomes = await (event.organizationId
      ? this.prisma.runInOrganization(event.organizationId, dispatch)
      : this.prisma.runAsSystem(dispatch));
    const failure = outcomes.find(isRejected);
    if (failure) throw failure.reason;
  }

  async publishAll(events: DomainEvent[]): Promise<void> {
    for (const event of events) {
      await this.publish(event);
    }
  }
}
