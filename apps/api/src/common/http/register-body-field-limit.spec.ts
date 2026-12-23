import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { MAX_BODY_FIELDS, registerBodyFieldLimit } from './register-body-field-limit';

function fieldsOf(count: number): Record<string, number> {
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [`field${index}`, 1]));
}

function nested(depth: number): string {
  return `${'['.repeat(depth)}1${']'.repeat(depth)}`;
}

describe('registerBodyFieldLimit', () => {
  async function send(payload: string) {
    const handler = vi.fn(async () => ({ ok: true }));
    const fastify = Fastify();
    registerBodyFieldLimit(fastify);
    fastify.post('/probe', handler);
    const reply = await fastify.inject({
      method: 'POST',
      url: '/probe',
      headers: { 'content-type': 'application/json' },
      payload,
    });
    return { reply, handler };
  }

  it('lets a body at the limit through', async () => {
    const { reply, handler } = await send(JSON.stringify(fieldsOf(MAX_BODY_FIELDS)));

    expect(reply.statusCode).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it('lets one large text field through', async () => {
    const { reply } = await send(JSON.stringify({ content: 'a'.repeat(1_000_000) }));

    expect(reply.statusCode).toBe(200);
  });

  it.each([
    ['too many fields', JSON.stringify(fieldsOf(MAX_BODY_FIELDS + 1))],
    ['too many levels', `{"value":${nested(30_000)}}`],
  ])('refuses a body with %s before the handler runs', async (_label, payload) => {
    const { reply, handler } = await send(payload);

    expect(reply.statusCode).toBe(413);
    expect(reply.headers['content-type']).toContain('application/problem+json');
    expect(reply.json()).toMatchObject({ status: 413, code: 'payload_too_large' });
    expect(handler).not.toHaveBeenCalled();
  });
});
