import type { I18nService } from 'nestjs-i18n';
import { translateOrFallback } from '@nestjs-fastify-nx/infra/i18n';
import type { EmailTemplate } from '@nestjs-fastify-nx/shared';

export interface AuthMailDispatcher {
  send(opts: {
    to: string;
    subject: string;
    body: string;
    templateId?: EmailTemplate;
  }): Promise<void>;
}

interface TransactionalEmailsContext {
  readonly mail: AuthMailDispatcher;
  readonly i18n: I18nService;
  readonly frontendBase: string;
}

export type EmailKeys = Record<string, string> & {
  subject: string;
  greeting: string;
  greeting_named: string;
};

export interface TransactionalEmail<T extends EmailKeys> {
  readonly to: string;
  readonly keys: T;
  readonly subjectArgs?: Record<string, unknown>;
  readonly templateId: EmailTemplate;
  readonly paragraphs: readonly EmailParagraphSpec<T>[];
}

export class TransactionalEmails {
  constructor(private readonly context: TransactionalEmailsContext) {}

  pageLink(path: string, query: Readonly<Record<string, string>>): string {
    return `${this.context.frontendBase}${path}?${new URLSearchParams(query).toString()}`;
  }

  tokenLink(path: string, token: string): string {
    return this.pageLink(path, { token });
  }

  async send<T extends EmailKeys>(
    lang: string,
    { to, keys, subjectArgs, templateId, paragraphs }: TransactionalEmail<T>,
  ): Promise<void> {
    const { mail, i18n } = this.context;
    const body = await renderEmail(i18n, lang, keys, paragraphs);
    const subject = await translateOrFallback(i18n, keys.subject, { lang, args: subjectArgs });
    await mail.send({ to, subject, body, templateId });
  }
}

// One layout for every transactional email: the templates differ only in their paragraphs,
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

function greeting(
  i18n: I18nService,
  lang: string,
  keys: EmailKeys,
  name?: string,
): Promise<string> {
  if (!name) return translateOrFallback(i18n, keys.greeting, { lang });
  return translateOrFallback(i18n, keys.greeting_named, { lang, args: { name: escapeHtml(name) } });
}

type EmailParagraphSpec<T> =
  | { kind: 'greeting'; name?: string }
  | { kind: 'link'; link: string }
  | { kind: 'text'; key: keyof T & string; args?: Record<string, unknown> };

async function renderEmail<T extends EmailKeys>(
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
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
