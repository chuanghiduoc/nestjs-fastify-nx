import { Inject } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { EVENT_PUBLISHER_PORT, type EventPublisherPort } from '@nestjs-fastify-nx/core';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import type { UserBanChangedPayload } from '../../contract';
import {
  USER_REPOSITORY_PORT,
  type UserRepositoryPort,
} from '../../domain/ports/user-repository.port';
import { userNotFound } from '../user-errors';

export class UnbanUserCommand extends Command<void> {
  constructor(
    readonly actorId: string,
    readonly userId: string,
  ) {
    super();
  }
}

@CommandHandler(UnbanUserCommand)
export class UnbanUserHandler implements ICommandHandler<UnbanUserCommand, void> {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(USER_REPOSITORY_PORT) private readonly users: UserRepositoryPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute({ actorId, userId }: UnbanUserCommand): Promise<void> {
    const payload: UserBanChangedPayload = { actorId };

    await this.prisma.transaction(async () => {
      if (!(await this.users.findById(userId))) throw userNotFound();
      if (!(await this.users.unban(userId))) return;

      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.USERS_UNBANNED,
        aggregateId: userId,
        occurredAt: new Date(),
        organizationId: null,
        payload,
      });
    });
  }
}
