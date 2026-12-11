import { z } from 'zod';

export const UPLOAD_VERIFICATION_DISPATCHER = Symbol('UPLOAD_VERIFICATION_DISPATCHER');

export const uploadVerificationRequestSchema = z.object({
  organizationId: z.uuid(),
  key: z.string().min(1),
  declaredContentType: z.string().min(1),
  bucket: z.string().min(1),
  correlationId: z.string().optional(),
});

export type UploadVerificationRequest = z.infer<typeof uploadVerificationRequestSchema>;

// Application stays free of BullMQ: the api binds this to the queue, and a test binds it to a spy.
export interface UploadVerificationDispatcher {
  dispatch(request: UploadVerificationRequest): Promise<void>;
}
