import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { DomainException, type DomainEvent } from '@nestjs-fastify-nx/core';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import {
  BULL_JOB_NAMES,
  DOMAIN_EVENTS,
  EMAIL_JOB_ATTEMPTS,
  EMAIL_TEMPLATES,
  QUEUE_NAMES,
  RETRIED_JOB_OPTIONS,
  type EmailNotificationPayload,
} from '@nestjs-fastify-nx/shared';
import { userRegisteredPayloadSchema } from '../../contract';

function undeliverableRegistration(): DomainException {
  return new DomainException({
    kind: 'malformed',
    code: ERROR_CODES.BUSINESS_RULE_VIOLATION,
    title: 'Invalid domain event',
    permanent: true,
    violations: [
      {
        path: 'payload',
        code: ERROR_CODES.BUSINESS_RULE_VIOLATION,
        message: 'Registration event is not deliverable',
      },
    ],
  });
}

@Injectable()
export class UserRegisteredListener {
  private readonly logger = new Logger(UserRegisteredListener.name);

  constructor(
    @InjectQueue(QUEUE_NAMES.EMAIL_NOTIFICATION)
    private readonly emailQueue: Queue<EmailNotificationPayload>,
  ) {}

  // The outbox relay must await this deferred listener and receive queue failures. Nest's
  // default `suppressErrors: true` would otherwise log the error and mark the row processed.
  // The relay reconstructs a plain DomainEvent from the outbox row, so the payload is parsed
  // here rather than trusted.
  @OnEvent(DOMAIN_EVENTS.USERS_REGISTERED, { async: true, promisify: true, suppressErrors: false })
  async handle(event: DomainEvent): Promise<void> {
    const parsed = userRegisteredPayloadSchema.safeParse(event.payload);
    if (!parsed.success) throw undeliverableRegistration();

    // BullMQ deduplicates on jobId — outbox redelivery never produces a second email.
    // BullMQ rejects ':' in jobIds — use '__' as separator.
    const jobId = `${BULL_JOB_NAMES.WELCOME_EMAIL}__${event.eventId}`;
    await this.emailQueue.add(
      BULL_JOB_NAMES.WELCOME_EMAIL,
      {
        to: parsed.data.email,
        subject: 'Welcome to the platform!',
        body: `Thank you for registering. Your account ID is ${event.aggregateId}.`,
        templateId: EMAIL_TEMPLATES.WELCOME,
        variables: { userId: event.aggregateId, email: parsed.data.email },
      },
      {
        jobId,
        ...RETRIED_JOB_OPTIONS,
        attempts: EMAIL_JOB_ATTEMPTS,
      },
    );

    // Structured, no email — pino redaction only covers object keys, not string interpolation.
    this.logger.log({ jobId, userId: event.aggregateId }, 'Enqueued welcome-email');
  }
}
