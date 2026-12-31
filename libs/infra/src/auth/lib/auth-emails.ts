import { resolveRequestLocale } from '@nestjs-fastify-nx/infra/i18n';
import { I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import { EMAIL_TEMPLATES } from '@nestjs-fastify-nx/shared';
import {
  escapeHtml,
  type EmailKeys,
  type TransactionalEmail,
  type TransactionalEmails,
} from './transactional-emails';

export const EMAIL_VERIFICATION_EXPIRES_IN_HOURS = 24;

interface TokenEmail {
  readonly user: { readonly name: string; readonly email: string };
  readonly token: string;
}

interface InvitationEmail {
  readonly id: string;
  readonly email: string;
  readonly role: string;
  readonly organization: { readonly name: string };
  readonly inviter: { readonly user: { readonly name: string; readonly email: string } };
  readonly invitation: { readonly expiresAt: Date };
}

export class AuthEmails {
  constructor(private readonly emails: TransactionalEmails) {}

  sendPasswordReset({ user, token }: TokenEmail, request?: Request): Promise<void> {
    return this.send(request, {
      to: user.email,
      keys: I18N_KEYS.emails.password_reset,
      templateId: EMAIL_TEMPLATES.PASSWORD_RESET,
      paragraphs: [
        { kind: 'greeting', name: user.name },
        { kind: 'text', key: 'lead' },
        { kind: 'link', link: this.emails.tokenLink('/reset', token) },
        { kind: 'text', key: 'ignore' },
      ],
    });
  }

  sendEmailVerification({ user, token }: TokenEmail, request?: Request): Promise<void> {
    return this.send(request, {
      to: user.email,
      keys: I18N_KEYS.emails.email_verification,
      templateId: EMAIL_TEMPLATES.EMAIL_VERIFICATION,
      paragraphs: [
        { kind: 'greeting', name: user.name },
        { kind: 'text', key: 'lead' },
        { kind: 'link', link: this.emails.tokenLink('/verify-email', token) },
        {
          kind: 'text',
          key: 'expiry',
          args: { hours: String(EMAIL_VERIFICATION_EXPIRES_IN_HOURS) },
        },
      ],
    });
  }

  sendEmailChange(
    { user, newEmail, token }: TokenEmail & { readonly newEmail: string },
    request?: Request,
  ): Promise<void> {
    return this.send(request, {
      to: user.email,
      keys: I18N_KEYS.emails.email_change,
      templateId: EMAIL_TEMPLATES.EMAIL_CHANGE_CONFIRMATION,
      paragraphs: [
        { kind: 'greeting', name: user.name },
        { kind: 'text', key: 'lead' },
        { kind: 'text', key: 'target', args: { newEmail: escapeHtml(newEmail) } },
        { kind: 'link', link: this.emails.tokenLink('/verify-email', token) },
        { kind: 'text', key: 'not_you' },
      ],
    });
  }

  sendAccountDeletion({ user, token }: TokenEmail, request?: Request): Promise<void> {
    return this.send(request, {
      to: user.email,
      keys: I18N_KEYS.emails.account_deletion,
      templateId: EMAIL_TEMPLATES.ACCOUNT_DELETION,
      paragraphs: [
        { kind: 'greeting', name: user.name },
        { kind: 'text', key: 'warning' },
        { kind: 'text', key: 'confirm' },
        { kind: 'link', link: this.emails.tokenLink('/delete-account', token) },
        { kind: 'text', key: 'not_you' },
      ],
    });
  }

  sendInvitation(data: InvitationEmail, request?: Request): Promise<void> {
    const { organization, inviter, invitation } = data;
    return this.send(request, {
      to: data.email,
      keys: I18N_KEYS.emails.organization_invitation,
      subjectArgs: { organization: organization.name },
      templateId: EMAIL_TEMPLATES.ORGANIZATION_INVITATION,
      paragraphs: [
        { kind: 'greeting' },
        {
          kind: 'text',
          key: 'lead',
          args: {
            inviter: escapeHtml(inviter.user.name || inviter.user.email),
            organization: escapeHtml(organization.name),
          },
        },
        { kind: 'text', key: 'role', args: { role: escapeHtml(data.role) } },
        { kind: 'text', key: 'accept' },
        {
          kind: 'link',
          link: this.emails.pageLink('/accept-invitation', { id: data.id }),
        },
        { kind: 'text', key: 'expiry', args: { expiresAt: invitation.expiresAt.toISOString() } },
      ],
    });
  }

  private send<T extends EmailKeys>(
    request: Request | undefined,
    email: TransactionalEmail<T>,
  ): Promise<void> {
    return this.emails.send(resolveRequestLocale(request), email);
  }
}
