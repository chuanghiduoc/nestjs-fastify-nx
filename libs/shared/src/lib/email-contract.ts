import { z } from 'zod';

export const EMAIL_TEMPLATES = {
  WELCOME: 'welcome',
  EMAIL_VERIFICATION: 'email-verification',
  PASSWORD_RESET: 'password-reset',
  EMAIL_CHANGE_CONFIRMATION: 'email-change-confirmation',
  ACCOUNT_DELETION: 'account-deletion',
  ORGANIZATION_INVITATION: 'organization-invitation',
  ORGANIZATION_DELETION: 'organization-deletion',
} as const;

export type EmailTemplate = (typeof EMAIL_TEMPLATES)[keyof typeof EMAIL_TEMPLATES];

export const GENERIC_EMAIL_TEMPLATE = 'generic';

const SECRET_LINK_EMAIL_TEMPLATES: ReadonlySet<string> = new Set([
  EMAIL_TEMPLATES.EMAIL_VERIFICATION,
  EMAIL_TEMPLATES.PASSWORD_RESET,
  EMAIL_TEMPLATES.EMAIL_CHANGE_CONFIRMATION,
  EMAIL_TEMPLATES.ACCOUNT_DELETION,
  EMAIL_TEMPLATES.ORGANIZATION_INVITATION,
  EMAIL_TEMPLATES.ORGANIZATION_DELETION,
]);

const REDACTED_EMAIL_BODY = '[redacted: the body held a secret link]';

export function redactSecretEmailBody(payload: unknown): unknown {
  if (payload === null || typeof payload !== 'object' || !('templateId' in payload)) return payload;
  const { templateId } = payload;
  if (typeof templateId !== 'string' || !SECRET_LINK_EMAIL_TEMPLATES.has(templateId))
    return payload;
  return { ...payload, body: REDACTED_EMAIL_BODY };
}

export interface EmailNotificationPayload {
  to: string;
  subject: string;
  body: string;
  templateId?: EmailTemplate | typeof GENERIC_EMAIL_TEMPLATE;
  variables?: Record<string, string>;
  correlationId?: string;
}

export const emailNotificationPayloadSchema = z.object({
  to: z.email(),
  subject: z.string().min(1),
  body: z.string(),
  templateId: z.string().optional(),
  variables: z.record(z.string(), z.string()).optional(),
  correlationId: z.string().optional(),
});
