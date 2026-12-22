import type { I18nService } from 'nestjs-i18n';
import { resolveRequestLocale, translateOrFallback } from '@nestjs-fastify-nx/infra/i18n';
import { I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import { EMAIL_TEMPLATES, type EmailTemplate } from '@nestjs-fastify-nx/shared';

export interface AuthMailDispatcher {
  send(opts: {
    to: string;
    subject: string;
    body: string;
    templateId?: EmailTemplate;
  }): Promise<void>;
}

export const EMAIL_VERIFICATION_EXPIRES_IN_HOURS = 24;

interface AuthEmailsContext {
  readonly mail: AuthMailDispatcher;
  readonly i18n: I18nService;
  readonly frontendBase: string;
}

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

type EmailKeys = Record<string, string> & {
  subject: string;
  greeting: string;
  greeting_named: string;
};

interface AuthEmail<T extends EmailKeys> {
  readonly to: string;
  readonly keys: T;
  readonly subjectArgs?: Record<string, unknown>;
  readonly templateId: EmailTemplate;
  readonly paragraphs: readonly EmailParagraphSpec<T>[];
}

export class AuthEmails {
  constructor(private readonly context: AuthEmailsContext) {}

  sendPasswordReset({ user, token }: TokenEmail, request?: Request): Promise<void> {
    return this.send(request, {
      to: user.email,
      keys: I18N_KEYS.emails.password_reset,
      templateId: EMAIL_TEMPLATES.PASSWORD_RESET,
      paragraphs: [
        { kind: 'greeting', name: user.name },
        { kind: 'text', key: 'lead' },
        { kind: 'link', link: this.tokenLink('/reset', token) },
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
        { kind: 'link', link: this.tokenLink('/verify-email', token) },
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
        { kind: 'link', link: this.tokenLink('/verify-email', token) },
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
        { kind: 'link', link: this.tokenLink('/delete-account', token) },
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
          link: `${this.context.frontendBase}/accept-invitation?id=${encodeURIComponent(data.id)}`,
        },
        { kind: 'text', key: 'expiry', args: { expiresAt: invitation.expiresAt.toISOString() } },
      ],
    });
  }

  private tokenLink(path: string, token: string): string {
    return `${this.context.frontendBase}${path}?token=${encodeURIComponent(token)}`;
  }

  private async send<T extends EmailKeys>(
    request: Request | undefined,
    { to, keys, subjectArgs, templateId, paragraphs }: AuthEmail<T>,
  ): Promise<void> {
    const { mail, i18n } = this.context;
    const lang = resolveRequestLocale(request);
    const body = await renderAuthEmail(i18n, lang, keys, paragraphs);
    const subject = await translateOrFallback(i18n, keys.subject, { lang, args: subjectArgs });
    await mail.send({ to, subject, body, templateId });
  }
}

// One layout for every transactional email: the five templates differ only in their paragraphs,
// so the markup, the inline style and the escaping rule are maintained in one place.
function emailLayout(paragraphs: readonly string[]): string {
  const body = paragraphs.map((paragraph) => `<p>${paragraph}</p>`).join('\n');
  return `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.5">
${body}
</body></html>`;
}

// Links are the only interpolation that is a URL rather than translated copy.
function linkParagraph(link: string): string {
  const escaped = escapeHtml(assertHttpLink(link));
  return `<a href="${escaped}">${escaped}</a>`;
}

async function greeting(
  i18n: I18nService,
  lang: string,
  namespaceKeys: { greeting: string; greeting_named: string },
  name?: string,
): Promise<string> {
  if (name) {
    return translateOrFallback(i18n, namespaceKeys.greeting_named, {
      lang,
      args: { name: escapeHtml(name) },
    });
  }
  return translateOrFallback(i18n, namespaceKeys.greeting, { lang });
}

type EmailParagraphSpec<T> =
  | { kind: 'greeting'; name?: string }
  | { kind: 'link'; link: string }
  | { kind: 'text'; key: keyof T & string; args?: Record<string, unknown> };

async function renderAuthEmail<
  T extends Record<string, string> & { greeting: string; greeting_named: string },
>(
  i18n: I18nService,
  lang: string,
  keys: T,
  specs: readonly EmailParagraphSpec<T>[],
): Promise<string> {
  const paragraphs = await Promise.all(
    specs.map((spec) => {
      switch (spec.kind) {
        case 'greeting':
          return greeting(i18n, lang, keys, spec.name);
        case 'link':
          return Promise.resolve(linkParagraph(spec.link));
        case 'text':
          return translateOrFallback(i18n, keys[spec.key], { lang, args: spec.args });
      }
    }),
  );
  return emailLayout(paragraphs);
}

const EMAIL_LINK_PROTOCOLS = new Set(['http:', 'https:']);

export function assertHttpLink(link: string): string {
  let protocol: string;
  try {
    protocol = new URL(link).protocol;
  } catch {
    throw new Error('Refusing to embed an unparseable link in an email — check FRONTEND_BASE_URL');
  }
  if (!EMAIL_LINK_PROTOCOLS.has(protocol)) {
    throw new Error(
      `Refusing to embed a "${protocol}" link in an email — check FRONTEND_BASE_URL (http/https only)`,
    );
  }
  return link;
}

// Escapes the five characters that can break out of HTML text or a quoted attribute. Scheme safety
// for hrefs is assertHttpLink's job, not this function's.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
