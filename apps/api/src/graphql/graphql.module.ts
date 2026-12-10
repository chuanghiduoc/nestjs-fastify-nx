import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GraphQLModule } from '@nestjs/graphql';
import { MercuriusDriver, type MercuriusDriverConfig } from '@nestjs/mercurius';
import { NoSchemaIntrospectionCustomRule } from 'graphql';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { UsersModule } from '@nestjs-fastify-nx/modules/users';
import type { EnvConfig } from '../config/env.validation';
import { GRAPHQL_PATH } from '../common/http/global-prefix';
import { createGraphqlErrorFormatter } from './graphql-error-formatter';
import { createSelectionLimitRule } from './graphql-selection-limit.rule';
import { UserResolver } from './resolvers/user.resolver';

// Bounds nested-selection attacks (e.g. deeply recursive relation fields) that a single
// NoSchemaIntrospectionCustomRule does not cover. Mercurius rejects with MER_ERR_GQL_QUERY_DEPTH
// before execution — no resolver work is spent on a query over this depth. GraphiQL's own startup
// introspection query has a depth of 7, so this must stay above that or local dev breaks.
export const GRAPHQL_MAX_QUERY_DEPTH = 10;

export const GRAPHQL_MAX_QUERY_TOKENS = 2_000;
export const GRAPHQL_MAX_QUERY_SELECTIONS = 500;
export const GRAPHQL_MAX_QUERY_ALIASES = 30;

export const GRAPHQL_PARSE_OPTIONS = { maxTokens: GRAPHQL_MAX_QUERY_TOKENS };
export const GRAPHQL_SELECTION_LIMIT_RULE = createSelectionLimitRule({
  maxSelections: GRAPHQL_MAX_QUERY_SELECTIONS,
  maxAliases: GRAPHQL_MAX_QUERY_ALIASES,
});

@Module({
  imports: [
    GraphQLModule.forRootAsync<MercuriusDriverConfig>({
      driver: MercuriusDriver,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>) => {
        const isProduction = config.get('NODE_ENV', { infer: true }) === 'production';
        return {
          autoSchemaFile: true,
          graphiql: isProduction ? false : 'graphiql',
          path: GRAPHQL_PATH,
          context: (req: FastifyRequest, reply: FastifyReply) => ({ req, reply }),
          validationRules: isProduction
            ? [NoSchemaIntrospectionCustomRule, GRAPHQL_SELECTION_LIMIT_RULE]
            : [GRAPHQL_SELECTION_LIMIT_RULE],
          graphql: { parseOptions: GRAPHQL_PARSE_OPTIONS },
          queryDepth: GRAPHQL_MAX_QUERY_DEPTH,
          // Unexpected resolver failures are always masked. Local debugging uses structured logs,
          // never a client-visible stack/driver message.
          errorFormatter: createGraphqlErrorFormatter(),
        };
      },
    }),
    UsersModule,
  ],
  providers: [UserResolver],
})
export class GraphqlModule {}
