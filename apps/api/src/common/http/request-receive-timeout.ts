import { positiveIntEnv } from '@nestjs-fastify-nx/shared';

const DEFAULT_UPLOAD_REQUEST_TIMEOUT_MS = 900_000;
const REQUEST_RECEIVE_MARGIN_MS = 30_000;

export function requestReceiveTimeoutMs(): number {
  return (
    positiveIntEnv('UPLOAD_REQUEST_TIMEOUT_MS', DEFAULT_UPLOAD_REQUEST_TIMEOUT_MS) +
    REQUEST_RECEIVE_MARGIN_MS
  );
}
