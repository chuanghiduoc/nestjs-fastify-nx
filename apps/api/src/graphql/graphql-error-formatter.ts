import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import {
  isDomainException,
  REQUEST_CONTEXT_KEYS,
  type RequestContextStore,
} from '@nestjs-fastify-nx/core';
import * as Sentry from '@sentry/nestjs';
import { GraphQLError } from 'graphql';
import { ClsServiceManager } from 'nestjs-cls';
import { defaultErrorFormatter } from 'mercurius';
import { normalizeException } from '../common/filters/global-exception.filter';
import { ClientGraphqlError } from './client-graphql-error';
import type { MercuriusContext } from 'mercurius';
import type { ExecutionResult } from 'graphql';

const MASKED_MESSAGE = 'Internal server error';
const MERCURIUS_REQUEST_ERROR_CODE_PREFIX = 'MER_ERR_GQL_';

type Execution = ExecutionResult & Required<Pick<ExecutionResult, 'errors'>>;

const logger = new Logger('GraphqlErrorFormatter');

function isMercuriusClientError(original: Error): boolean {
  const { code, statusCode } = original as Error & { code?: unknown; statusCode?: unknown };
  return (
    typeof code === 'string' &&
    code.startsWith(MERCURIUS_REQUEST_ERROR_CODE_PREFIX) &&
    typeof statusCode === 'number' &&
    statusCode < HttpStatus.INTERNAL_SERVER_ERROR
  );
}

// Same rule GlobalExceptionFilter applies to REST. A GraphQL-level error (syntax, validation) has
// no cause and only describes the client's own query, so it is not internal.
function isInternalFailure(error: GraphQLError): boolean {
  const original = error.cause;
  if (!original || original instanceof ClientGraphqlError) return false;
  // A domain failure is raised for the client to act on and never denotes an internal fault, so it
  // is readable here without being an HttpException — the transport, not the domain, owns status.
  if (isDomainException(original)) return false;
  if (original instanceof Error && isMercuriusClientError(original)) return false;
  if (original instanceof HttpException) {
    return original.getStatus() >= HttpStatus.INTERNAL_SERVER_ERROR;
  }
  return true;
}

function isServerFault(error: GraphQLError): boolean {
  const original = error.cause;
  return (
    isInternalFailure(error) || (isDomainException(original) && original.kind === 'unavailable')
  );
}

function report(failure: Error): void {
  if (normalizeException(failure).status < HttpStatus.INTERNAL_SERVER_ERROR) {
    logger.warn({ err: failure }, 'Refused GraphQL request');
    return;
  }
  logger.error({ err: failure }, 'Unhandled GraphQL exception');
  const cls = ClsServiceManager.getClsService<RequestContextStore>();
  Sentry.captureException(failure, {
    tags: {
      requestId: cls.get(REQUEST_CONTEXT_KEYS.requestId),
      correlationId: cls.get(REQUEST_CONTEXT_KEYS.correlationId),
    },
  });
}

// The cause is dropped deliberately — carrying it forward puts the message back into the
// serialized error.
function mask(error: GraphQLError): GraphQLError {
  return new GraphQLError(MASKED_MESSAGE, {
    nodes: error.nodes,
    source: error.source,
    positions: error.positions,
    path: error.path,
    // Extensions are serialized too and may contain exception.response, cause, stacktrace, or
    // adapter metadata. Rebuild them instead of preserving the source.
    extensions: { code: 'INTERNAL_SERVER_ERROR' },
  });
}

/**
 * Mercurius' default formatter serializes every error's `message` verbatim, so without this an
 * unexpected resolver failure answers a GraphQL client with the raw
 * message while REST answers "Internal Server Error".
 *
 * Masking runs before delegating because the default formatter serializes eagerly and flattens
 * nested validation errors — afterwards there is no `cause` left to judge by. Every server
 * fault is reported here, because an error outside a resolver never reaches GlobalExceptionFilter.
 */
export function createGraphqlErrorFormatter() {
  return (execution: Execution, context: MercuriusContext) => {
    const errors = execution.errors.map((error) => {
      if (isServerFault(error)) report(error.cause instanceof Error ? error.cause : error);
      return isInternalFailure(error) ? mask(error) : error;
    });
    return defaultErrorFormatter({ ...execution, errors }, context);
  };
}
