import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { getIntrospectionQuery, parse } from 'graphql';
import mercurius from 'mercurius';
import {
  GRAPHQL_MAX_QUERY_ALIASES,
  GRAPHQL_MAX_QUERY_SELECTIONS,
  GRAPHQL_MAX_QUERY_TOKENS,
  GRAPHQL_PARSE_OPTIONS,
  GRAPHQL_SELECTION_LIMIT_RULE,
} from './graphql.module';

const schema = `
  type User {
    id: ID!
    email: String
    friend: User
  }

  type Query {
    me: User
  }
`;

const ALIAS_LIMIT_MESSAGE = `Query uses more than ${GRAPHQL_MAX_QUERY_ALIASES} aliases.`;
const SELECTION_LIMIT_MESSAGE = `Query expands to more than ${GRAPHQL_MAX_QUERY_SELECTIONS} selections.`;

function aliasedRootFields(count: number): string {
  return Array.from({ length: count }, (_, index) => `a${index}: me { id }`).join(' ');
}

function aliasedScalars(count: number): string {
  return Array.from({ length: count }, (_, index) => `s${index}: email`).join(' ');
}

describe('GraphQL selection limits', () => {
  let fastify: FastifyInstance;
  let resolverCalls: number;

  beforeEach(async () => {
    resolverCalls = 0;
    fastify = Fastify();
    await fastify.register(mercurius, {
      schema,
      resolvers: {
        Query: {
          me: () => {
            resolverCalls += 1;
            return { id: '1', email: 'user@example.com', friend: null };
          },
        },
      },
      graphiql: false,
      validationRules: [GRAPHQL_SELECTION_LIMIT_RULE],
      graphql: { parseOptions: GRAPHQL_PARSE_OPTIONS },
    });
  });

  afterEach(async () => {
    await fastify.close();
  });

  const post = (query: string) =>
    fastify.inject({ method: 'POST', url: '/graphql', payload: { query } });

  const messagesOf = (body: { errors?: { message: string }[] }): string[] =>
    (body.errors ?? []).map((error) => error.message);

  it('refuses a query over the alias limit before any resolver runs', async () => {
    const response = await post(`{ ${aliasedRootFields(GRAPHQL_MAX_QUERY_ALIASES + 1)} }`);

    expect(response.statusCode).toBe(400);
    expect(messagesOf(response.json())).toEqual([ALIAS_LIMIT_MESSAGE]);
    expect(resolverCalls).toBe(0);
  });

  it('runs a query that uses exactly the alias limit', async () => {
    const response = await post(`{ ${aliasedRootFields(GRAPHQL_MAX_QUERY_ALIASES)} }`);

    expect(response.statusCode).toBe(200);
    expect(response.json().errors).toBeUndefined();
    expect(resolverCalls).toBe(GRAPHQL_MAX_QUERY_ALIASES);
  });

  it('refuses the same alias flood sent over GET', async () => {
    const query = `{ ${aliasedRootFields(GRAPHQL_MAX_QUERY_ALIASES + 1)} }`;

    const response = await fastify.inject({ method: 'GET', url: '/graphql', query: { query } });

    expect(response.statusCode).toBe(400);
    expect(messagesOf(response.json())).toEqual([ALIAS_LIMIT_MESSAGE]);
    expect(resolverCalls).toBe(0);
  });

  it('counts the aliases of a fragment once for every place it is spread', async () => {
    const perFragment = GRAPHQL_MAX_QUERY_ALIASES / 2 + 1;
    const fragment = `fragment Aliased on User { ${aliasedScalars(perFragment)} }`;

    const spreadOnce = await post(`{ me { ...Aliased } } ${fragment}`);
    const spreadTwice = await post(`{ me { ...Aliased friend { ...Aliased } } } ${fragment}`);

    expect(spreadOnce.statusCode).toBe(200);
    expect(spreadTwice.statusCode).toBe(400);
    expect(messagesOf(spreadTwice.json())).toEqual([ALIAS_LIMIT_MESSAGE]);
  });

  it('refuses a query that expands past the selection limit through fragment reuse', async () => {
    const fragment = 'fragment Card on User { id email }';
    const spreads = Array.from(
      { length: Math.ceil(GRAPHQL_MAX_QUERY_SELECTIONS / 3) },
      () => '...Card',
    ).join(' ');

    const response = await post(`{ me { ${spreads} } } ${fragment}`);

    expect(response.statusCode).toBe(400);
    expect(messagesOf(response.json())).toEqual([SELECTION_LIMIT_MESSAGE]);
    expect(resolverCalls).toBe(0);
  });

  it('settles on a fragment cycle instead of expanding it forever', async () => {
    const response = await post(
      '{ me { ...A } } fragment A on User { ...B } fragment B on User { ...A }',
    );

    expect(messagesOf(response.json())).toContain(SELECTION_LIMIT_MESSAGE);
    expect(response.json().data).toBeNull();
    expect(resolverCalls).toBe(0);
  });

  it('refuses a document over the token limit while parsing it', async () => {
    const fields = Array.from({ length: GRAPHQL_MAX_QUERY_TOKENS }, () => 'id').join(' ');

    const response = await post(`{ me { ${fields} } }`);

    expect(response.statusCode).toBe(400);
    expect(messagesOf(response.json()).join(' ')).toMatch(
      new RegExp(`more tha[nt] ${GRAPHQL_MAX_QUERY_TOKENS} tokens`),
    );
    expect(resolverCalls).toBe(0);
  });

  it('applies the alias limit to a query sent as a JSON-encoded document', async () => {
    const document = parse(`{ ${aliasedRootFields(GRAPHQL_MAX_QUERY_ALIASES + 1)} }`, {
      noLocation: true,
    });

    const response = await post(JSON.stringify(document));

    expect(response.statusCode).toBe(400);
    expect(messagesOf(response.json())).toEqual([ALIAS_LIMIT_MESSAGE]);
    expect(resolverCalls).toBe(0);
  });

  it.each([
    { name: 'default', options: {} },
    {
      name: 'every optional field',
      options: {
        descriptions: true,
        specifiedByUrl: true,
        directiveIsRepeatable: true,
        schemaDescription: true,
        inputValueDeprecation: true,
        oneOf: true,
      },
    },
  ])('still answers the standard introspection query ($name)', async ({ options }) => {
    const response = await post(getIntrospectionQuery(options));

    expect(response.statusCode).toBe(200);
    expect(response.json().errors).toBeUndefined();
    expect(response.json().data.__schema.queryType.name).toBe('Query');
  });
});
