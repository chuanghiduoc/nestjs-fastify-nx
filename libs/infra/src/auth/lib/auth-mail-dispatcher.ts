import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import type { Queue } from 'bullmq';
import {
  BULL_JOB_NAMES,
  EMAIL_JOB_ATTEMPTS,
  GENERIC_EMAIL_TEMPLATE,
  RETRIED_JOB_OPTIONS,
  safeErrorSummary,
  type EmailNotificationPayload,
} from '@nestjs-fastify-nx/shared';
import type { AuthMailDispatcher } from './transactional-emails';

const JOB_ID_FINGERPRINT_LENGTH = 32;
const SENT_AUTH_EMAIL_RETENTION = { age: 60 * 60 };
const FAILED_AUTH_EMAIL_RETENTION = { age: 48 * 60 * 60 };

const logger = new Logger('AuthMailDispatcher');

export class EmailNotQueuedError extends Error {}

export function createAuthMailDispatcher(
  emailQueue: Queue<EmailNotificationPayload>,
): AuthMailDispatcher {
  return {
    send: async ({ to, subject, body, templateId }) => {
      // Content fingerprint keeps the jobId idempotent: a retried callback
      // with the identical email dedupes, while a fresh token (new body)
      // produces a new id and still sends. BullMQ rejects ':' in jobIds.
      const template = templateId ?? GENERIC_EMAIL_TEMPLATE;
      const label = template.replace(/[^a-zA-Z0-9_-]/g, '-');
      const fingerprint = createHash('sha256')
        .update(`${template}|${to}|${subject}|${body}`)
        .digest('hex')
        .slice(0, JOB_ID_FINGERPRINT_LENGTH);
      const jobId = `${BULL_JOB_NAMES.AUTH_EMAIL}__${label}__${fingerprint}`;
      const refusal = await emailQueue
        .add(
          templateId ?? BULL_JOB_NAMES.AUTH_EMAIL,
          { to, subject, body, templateId },
          {
            jobId,
            ...RETRIED_JOB_OPTIONS,
            attempts: EMAIL_JOB_ATTEMPTS,
            removeOnComplete: SENT_AUTH_EMAIL_RETENTION,
            removeOnFail: FAILED_AUTH_EMAIL_RETENTION,
          },
        )
        .then(
          () => undefined,
          (error: unknown) => ({ error }),
        );
      if (!refusal) return;
      const reason = safeErrorSummary(refusal.error);
      logger.error(
        { template, reason },
        'Auth email was not queued; the recipient will not receive it',
      );
      Sentry.captureException(refusal.error, { tags: { queue: emailQueue.name, template } });
      throw new EmailNotQueuedError(`Auth email was not queued: ${reason}`);
    },
  };
}
