import { Injectable } from '@nestjs/common';
import { DomainException } from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import {
  EmailNotQueuedError,
  escapeHtml,
  TransactionalEmails,
} from '@nestjs-fastify-nx/infra/auth';
import { EMAIL_TEMPLATES } from '@nestjs-fastify-nx/shared';
import type {
  DeletionConfirmationMail,
  OrganizationDeletionDispatcher,
} from '../../application/ports/organization-deletion.dispatcher';

function unavailableWhenNotQueued(error: unknown): unknown {
  if (!(error instanceof EmailNotQueuedError)) return error;
  return new DomainException({
    kind: 'unavailable',
    code: ERROR_CODES.SERVICE_UNAVAILABLE,
    title: 'The confirmation email could not be queued',
    permanent: false,
    violations: [],
  });
}

@Injectable()
export class MailOrganizationDeletionDispatcher implements OrganizationDeletionDispatcher {
  constructor(private readonly emails: TransactionalEmails) {}

  async dispatch(mail: DeletionConfirmationMail): Promise<void> {
    const { recipient, organizationName } = mail;
    try {
      await this.emails.send(mail.locale, {
        to: recipient.email,
        keys: I18N_KEYS.emails.organization_deletion,
        subjectArgs: { organization: organizationName },
        templateId: EMAIL_TEMPLATES.ORGANIZATION_DELETION,
        paragraphs: [
          { kind: 'greeting', name: recipient.name },
          { kind: 'text', key: 'warning', args: { organization: escapeHtml(organizationName) } },
          { kind: 'text', key: 'grace', args: { days: String(mail.graceDays) } },
          { kind: 'text', key: 'confirm' },
          { kind: 'link', link: this.emails.tokenLink('/delete-organization', mail.token) },
          { kind: 'text', key: 'expiry', args: { hours: String(mail.tokenValidHours) } },
          { kind: 'text', key: 'not_you' },
        ],
      });
    } catch (error) {
      throw unavailableWhenNotQueued(error);
    }
  }
}
