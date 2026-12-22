import { z } from 'zod';

export const fileDeletedPayloadSchema = z.object({
  userId: z.uuid(),
  ownerId: z.uuid(),
  key: z.string(),
});
export type FileDeletedPayload = z.infer<typeof fileDeletedPayloadSchema>;
