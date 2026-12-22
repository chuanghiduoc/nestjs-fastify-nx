import { APIError } from 'better-auth/api';
import {
  isDomainException,
  type DomainErrorKind,
  type DomainException,
} from '@nestjs-fastify-nx/core';

const API_STATUS_BY_KIND = {
  malformed: 'BAD_REQUEST',
  validation: 'UNPROCESSABLE_ENTITY',
  conflict: 'CONFLICT',
  not_found: 'NOT_FOUND',
  forbidden: 'FORBIDDEN',
  unavailable: 'SERVICE_UNAVAILABLE',
} as const satisfies Record<DomainErrorKind, string>;

function refusalBody({ code, message }: DomainException): { code: string; message: string } {
  return { code, message };
}

export function toApiError(refusal: DomainException): APIError {
  return new APIError(API_STATUS_BY_KIND[refusal.kind], refusalBody(refusal));
}

export function toRefusalResponse(refusal: DomainException): Response {
  return Response.json(refusalBody(refusal), { status: toApiError(refusal).statusCode });
}

export async function withApiErrors(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (isDomainException(error)) throw toApiError(error);
    throw error;
  }
}
