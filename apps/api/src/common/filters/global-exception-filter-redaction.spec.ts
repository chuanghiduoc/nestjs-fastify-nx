import { describe, it, expect, afterEach, vi } from 'vitest';
import { HttpException, HttpStatus, InternalServerErrorException } from '@nestjs/common';
import { SqlQueryError } from '@prisma/orm-family-sql/errors';
import { DomainException } from '@nestjs-fastify-nx/core';
import { normalizeException } from './global-exception.filter';

describe('normalizeException — transport redaction guard-rail (BE-4)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('redacts a 5xx HttpException without messageKey in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const exception = new HttpException(
      'pg pool exhausted: connection refused at 10.0.0.5:5432',
      500,
    );

    const result = normalizeException(exception);

    expect(result.detail).toBe('Internal Server Error');
    expect(result.detail).not.toMatch(/10\.0\.0\.5|pg pool/);
  });

  it('redacts a plain-string 5xx HttpException response in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const exception = new InternalServerErrorException(
      'stack: at Object.<anonymous> (/app/src/x.ts:12)',
    );

    const result = normalizeException(exception);

    expect(result.detail).toBe('Internal Server Error');
  });

  it('redacts the same 5xx exception outside production too', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const exception = new HttpException('pg pool exhausted', 500);

    const result = normalizeException(exception);

    expect(result.detail).toBe('Internal Server Error');
  });

  it('redacts a messageKey-carrying 5xx response too', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const exception = new HttpException(
      { messageKey: 'errors.storage.upload_failed', code: 'storage_upload_failed' },
      500,
    );

    const result = normalizeException(exception);

    expect(result.detail).toBe('Internal Server Error');
    expect(result.code).toBe('internal_server_error');
  });

  it('does not redact 4xx HttpExceptions in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const exception = new HttpException('email already registered', HttpStatus.CONFLICT);

    const result = normalizeException(exception);

    expect(result.detail).toBe('email already registered');
  });

  // A domain failure can no longer be misclassified as a 5xx: it carries no status at all, and the
  // filter derives one from `kind`, which only maps to client-correctable codes.
  it.each([
    ['malformed', HttpStatus.BAD_REQUEST],
    ['validation', HttpStatus.UNPROCESSABLE_ENTITY],
    ['conflict', HttpStatus.CONFLICT],
    ['not_found', HttpStatus.NOT_FOUND],
    ['forbidden', HttpStatus.FORBIDDEN],
  ] as const)('maps domain kind %s to %i and never to a 5xx', (kind, status) => {
    vi.stubEnv('NODE_ENV', 'production');

    const result = normalizeException(new DomainException({ kind, violations: [] }));

    expect(result.status).toBe(status);
    expect(result.status).toBeLessThan(HttpStatus.INTERNAL_SERVER_ERROR);
  });
});

describe('normalizeException — database error safety-net', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const queryError = (sqlState: string, message = 'duplicate key violates "users_email_key"') =>
    new SqlQueryError(message, { sqlState, constraint: 'users_email_key', table: 'users' });

  it.each([
    ['23505', HttpStatus.CONFLICT, 'conflict'],
    ['23503', HttpStatus.CONFLICT, 'conflict'],
    ['22P02', HttpStatus.BAD_REQUEST, 'bad_request'],
    ['53300', HttpStatus.SERVICE_UNAVAILABLE, 'service_unavailable'],
  ])('maps SQLSTATE %s to %i', (sqlState, status, code) => {
    const result = normalizeException(queryError(sqlState));
    expect(result).toMatchObject({ status, code });
    expect(JSON.stringify(result)).not.toMatch(/users_email_key|duplicate/);
  });

  it('reads the SQLSTATE of a commit failure from its cause', () => {
    const result = normalizeException(
      Object.assign(new Error('commit failed', { cause: queryError('23503') }), {
        code: 'RUNTIME.TRANSACTION_COMMIT_FAILED',
      }),
    );
    expect(result.status).toBe(HttpStatus.CONFLICT);
  });

  it('maps a transaction that ran out of time to 503', () => {
    const timeout = Object.assign(new Error('timed out'), { code: 'RUNTIME.TRANSACTION_TIMEOUT' });
    expect(normalizeException(timeout).status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
  });

  it.each([
    queryError('42P01', 'relation "private_table" does not exist'),
    Object.assign(new Error('Field "private_table" is unknown'), { code: 'ORM.FIELD_UNKNOWN' }),
  ])('redacts an unmapped database error in development too', (error) => {
    vi.stubEnv('NODE_ENV', 'development');
    const result = normalizeException(error);
    expect(result.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(JSON.stringify(result)).not.toMatch(/private_table/);
  });
});

describe('normalizeException — domain failures are not server faults', () => {
  // The GraphQL branch of the filter classifies with normalizeException too. Reading
  // `instanceof HttpException` there instead would score every DomainException as a 500 and page on
  // ordinary 4xx domain failures.
  it('never scores a client-correctable domain failure as a 5xx', () => {
    for (const kind of ['malformed', 'validation', 'conflict', 'not_found', 'forbidden'] as const) {
      const result = normalizeException(new DomainException({ kind, violations: [] }));
      expect(result.status).toBeLessThan(HttpStatus.INTERNAL_SERVER_ERROR);
    }
  });

  it('maps unavailable to 503 for transient infrastructure failures', () => {
    const result = normalizeException(new DomainException({ kind: 'unavailable', violations: [] }));
    expect(result.status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
  });

  // Without a messageKey the filter must fall back to its status-based localized default; using the
  // Error message would ship untranslated English as `detail` for every locale.
  it('leaves detail unset when the failure carries no message key', () => {
    const result = normalizeException(
      new DomainException({
        violations: [{ path: 'id', code: 'bad', message: 'id must be a valid UUID' }],
      }),
    );
    expect(result.detail).toBeUndefined();
  });

  it('uses the message key when one is provided', () => {
    const result = normalizeException(
      new DomainException({ messageKey: 'errors.users.not_found', violations: [] }),
    );
    expect(result.detail).toBe('errors.users.not_found');
  });
});
