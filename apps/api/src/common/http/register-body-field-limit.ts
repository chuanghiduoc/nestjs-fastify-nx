import { HttpStatus } from '@nestjs/common';
import type { FastifyInstance } from 'fastify';
import { sendProblem } from '../filters/problem-details.helper';

export const MAX_BODY_FIELDS = 1_000;

function exceedsFieldLimit(body: unknown): boolean {
  const pending: unknown[] = [body];
  let fieldCount = 0;
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) continue;
    const children: unknown[] = Object.values(value);
    fieldCount += children.length;
    if (fieldCount > MAX_BODY_FIELDS) return true;
    pending.push(...children);
  }
  return false;
}

export function registerBodyFieldLimit(fastify: FastifyInstance): void {
  fastify.addHook('preValidation', async (req, reply) => {
    if (!exceedsFieldLimit(req.body)) return;
    return sendProblem(req, reply, {
      status: HttpStatus.PAYLOAD_TOO_LARGE,
      detail: 'The request body has too many fields.',
    });
  });
}
