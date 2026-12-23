import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  isDomainException,
  type DomainEvent,
  type EventPublisherPort,
} from '@nestjs-fastify-nx/core';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';

function isRejected(outcome: PromiseSettledResult<unknown>): outcome is PromiseRejectedResult {
  return outcome.status === 'rejected';
}

function mayRecover(reason: unknown): boolean {
  return !(isDomainException(reason) && reason.permanent);
}

export const MISSING_LISTENER_ERROR = 'No listener registered for domain event';

export class MissingListenerError extends Error {
  constructor(eventType: string) {
    super(`${MISSING_LISTENER_ERROR} "${eventType}"`);
  }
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
      throw new MissingListenerError(event.eventType);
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
    const reasons = outcomes.filter(isRejected).map(({ reason }) => reason as unknown);
    if (reasons.length > 0) throw reasons.find(mayRecover) ?? reasons[0];
  }

  hasListener(eventType: string): boolean {
    return this.emitter.listeners(eventType).length > 0;
  }

  async publishAll(events: DomainEvent[]): Promise<void> {
    for (const event of events) {
      await this.publish(event);
    }
  }
}
