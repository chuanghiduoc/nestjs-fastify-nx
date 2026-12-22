import { describe, expect, it } from 'vitest';
import { DomainException, type DomainErrorKind } from '@nestjs-fastify-nx/core';
import { toRefusalResponse, withApiErrors } from './policy-refusal';

const CODE = 'fixture_code';
const MESSAGE = 'Fixture message';

function refusalOf(kind: DomainErrorKind): DomainException {
  return new DomainException({
    kind,
    code: CODE,
    violations: [{ path: 'fixture', code: CODE, message: MESSAGE }],
  });
}

describe('policy refusal', () => {
  it.each<[DomainErrorKind, number]>([
    ['malformed', 400],
    ['forbidden', 403],
    ['not_found', 404],
    ['conflict', 409],
    ['validation', 422],
    ['unavailable', 503],
  ])('answers a %s refusal with status %i, its code and its message', async (kind, status) => {
    const refusal = refusalOf(kind);
    const body = { code: CODE, message: MESSAGE };

    await expect(withApiErrors(() => Promise.reject(refusal))).rejects.toMatchObject({
      statusCode: status,
      body,
    });
    const response = toRefusalResponse(refusal);
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual(body);
  });

  it('does not translate an unexpected failure', async () => {
    const failure = new Error('connection lost');

    await expect(withApiErrors(() => Promise.reject(failure))).rejects.toBe(failure);
  });
});
