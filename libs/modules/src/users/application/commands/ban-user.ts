import { Inject } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  EVENT_PUBLISHER_PORT,
  type EventPublisherPort,
  TRANSACTION_PORT,
  type TransactionPort,
} from '@nestjs-fastify-nx/core';
import {
  SESSION_REVOKER_PORT,
  type SessionRevokerPort,
} from '@nestjs-fastify-nx/modules/sessions/contract';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import type { UserBanChangedPayload } from '../../contract';
import {
  USER_REPOSITORY_PORT,
  type UserRepositoryPort,
} from '../../domain/ports/user-repository.port';
import { notActiveAdmin, selfBanRefused, userNotFound } from '../user-errors';

export class BanUserCommand extends Command<void> {
  constructor(
    readonly actorId: string,
    readonly userId: string,
  ) {
    super();
  }
}

@CommandHandler(BanUserCommand)
export class BanUserHandler implements ICommandHandler<BanUserCommand, void> {
  constructor(
    @Inject(TRANSACTION_PORT) private readonly database: TransactionPort,
    @Inject(USER_REPOSITORY_PORT) private readonly users: UserRepositoryPort,
    @Inject(SESSION_REVOKER_PORT) private readonly sessions: SessionRevokerPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute({ actorId, userId }: BanUserCommand): Promise<void> {
    if (actorId === userId) throw selfBanRefused();
    const payload: UserBanChangedPayload = { actorId };

    await this.database.transaction(async () => {
      await this.users.lock([actorId, userId]);
      const actor = await this.users.findById(actorId);
      if (!actor?.isActiveAdmin) throw notActiveAdmin();
      if (!(await this.users.findById(userId))) throw userNotFound();
      if (!(await this.users.ban(userId))) return;

      await this.sessions.revokeAll(userId);
      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.USERS_BANNED,
        aggregateId: userId,
        occurredAt: new Date(),
        organizationId: null,
        payload,
      });
    });
  }
}
