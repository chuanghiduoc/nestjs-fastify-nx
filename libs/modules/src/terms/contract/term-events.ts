import { z } from 'zod';

const termVersionShape = {
  userId: z.uuid(),
  type: z.string(),
  version: z.string(),
};

export const termCreatedPayloadSchema = z.object({
  ...termVersionShape,
  publishedAt: z.iso.datetime().nullable(),
});
export type TermCreatedPayload = z.infer<typeof termCreatedPayloadSchema>;

export const termPublishedPayloadSchema = z.object({
  ...termVersionShape,
  publishedAt: z.iso.datetime(),
});
export type TermPublishedPayload = z.infer<typeof termPublishedPayloadSchema>;
