import { HttpStatus } from '@nestjs/common';
import { buildProblemDetails, statusCode, statusTitle } from './problem-details.helper';

export interface BetterAuthErrorContext {
  instance?: string;
  requestId: string;
  correlationId: string;
}

/**
 * Better Auth owns its own Fetch/Node response lifecycle, so resolved 5xx responses never reach
 * Fastify's onSend hook or Nest's exception filter. Replace the complete response here; inspecting
 * or copying its error body would reintroduce adapter/driver messages.
 */
export function maskBetterAuthServerResponse(
  response: Response,
  context: BetterAuthErrorContext,
): Response {
  const isEmptyFailure = response.status >= HttpStatus.BAD_REQUEST && response.body === null;
  if (response.status < HttpStatus.INTERNAL_SERVER_ERROR && !isEmptyFailure) return response;

  const body = JSON.stringify(
    buildProblemDetails({
      status: response.status,
      title: statusTitle(response.status),
      code: statusCode(response.status),
      instance: context.instance,
      requestId: context.requestId,
    }),
  );
  const headers = new Headers({
    'content-type': 'application/problem+json',
    'x-request-id': context.requestId,
    'x-correlation-id': context.correlationId,
  });
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter) headers.set('retry-after', retryAfter);

  return new Response(body, { status: response.status, headers });
}
