import { mergeNames } from './merge-names.mjs';

const OWN = '@nestjs-fastify-nx';
const CONTEXT = 'libs/modules/src/*';
const COMPOSITION = 'libs/composition/*/src';
const FOUNDATION = [OWN + '/core', OWN + '/contracts', OWN + '/shared'];
const CONTRACTS_OF_CONTEXTS = OWN + '/modules/*/contract';
const CONTEXT_APIS = [OWN + '/modules/*', CONTRACTS_OF_CONTEXTS];
const DATABASE = OWN + '/infra/database';
const NODE = 'node:*';
const PURE_PACKAGES = ['zod', 'node:crypto', 'node:stream'];
const QUERY_CONDITIONS = '@prisma/orm-postgres/orm-client';
const QUERY_VALUES = '@prisma/orm-postgres/runtime';

const INJECTION = ['Inject', 'Injectable', 'Logger'];
const DISPATCH = ['CommandBus', 'QueryBus'];
const OPERATION = [
  'Command',
  'CommandHandler',
  'ICommandHandler',
  'Query',
  'QueryHandler',
  'IQueryHandler',
];

const CORE_FOLDERS = [
  'authorization',
  'context',
  'cqrs',
  'domain',
  'errors',
  'pagination',
  'storage',
];
const SHARED_FILES = [
  'batched-purge',
  'cursor-pagination',
  'db-password-file',
  'domain-events',
  'email-contract',
  'env-readers',
  'env-schema',
  'id',
  'job-options',
  'logger-redact',
  'permissions',
  'queue-names',
  'redis-reconnect',
  'storable-time',
  'user-status',
  'with-timeout',
];
const ADAPTER_ROLES = [
  'adapter',
  'client',
  'dispatcher',
  'factory',
  'mapper',
  'provider',
  'query',
  'repository',
  'schema',
  'where',
];
const API_FOLDERS = [
  'bootstrap',
  'graphql',
  'websocket',
  'common/auth',
  'common/auth-http',
  'common/bull-board',
  'common/errors',
  'common/filters',
  'common/health',
  'common/http',
  'common/idempotency',
  'common/interceptors',
  'common/local-storage',
  'common/logging',
  'common/metrics',
  'common/pipes',
  'common/rate-limit',
  'common/redis',
  'common/swagger',
  'common/throttler',
];
const INFRA_FOLDERS = {
  auth: [
    'better-auth',
    '@prisma/orm-better-auth',
    '@nestjs/graphql',
    'nestjs-i18n',
    '@sentry/nestjs',
  ],
  authorization: ['@nestjs/graphql'],
  database: ['pg', '@prisma/orm-postgres/**', '@prisma/orm-family-sql/errors', '@nestjs/terminus'],
  i18n: ['nestjs-i18n'],
  mail: ['nodemailer'],
  messaging: ['@nestjs/event-emitter', '@prisma/orm-postgres/orm-client'],
  observability: ['nestjs-pino', 'pino', '@sentry/*', '@opentelemetry/*'],
  redis: ['ioredis'],
  storage: ['@aws-sdk/*'],
};

const oneOf = (names) => (names.length === 1 ? names[0] : '{' + names.join(',') + '}');

function contextKinds({ contextVendors, adapterRoles }) {
  return [
    {
      kind: 'barrel',
      scope: 'context',
      files: [CONTEXT + '/index.ts', 'libs/modules/src/index.ts'],
      hint: 'A barrel only exports files of its own context.',
      local: [
        'domain',
        'contract',
        'listener',
        'adapter',
        'operation',
        'application',
        'dto',
        'module',
        'presentation',
      ],
      packages: [],
    },
    {
      kind: 'contract',
      scope: 'context',
      files: [CONTEXT + '/contract/*.ts'],
      hint: 'A contract holds only the types and schemas that other contexts read.',
      local: ['contract'],
      packages: ['zod', OWN + '/shared'],
    },
    {
      kind: 'domain',
      scope: 'context',
      files: [
        CONTEXT + '/domain/*.ts',
        CONTEXT + '/domain/{entities,ports,value-objects}/*.ts',
        CONTEXT + '/*.{entity,port,types}.ts',
      ],
      hint: 'A domain file holds rules without a framework. Move input and output to an adapter.',
      local: ['domain'],
      packages: [...FOUNDATION, 'node:crypto'],
    },
    {
      kind: 'listener',
      scope: 'context',
      files: [CONTEXT + '/*.listener.ts', CONTEXT + '/application/listeners/*.listener.ts'],
      hint: 'A listener dispatches a command or adds a job. Do the slow work in a queue processor.',
      local: ['domain', 'contract', 'operation', 'application'],
      packages: [
        ...FOUNDATION,
        CONTRACTS_OF_CONTEXTS,
        '@nestjs/common',
        '@nestjs/cqrs',
        '@nestjs/event-emitter',
        '@nestjs/bullmq',
        'bullmq',
        'zod',
      ],
      names: {
        '@nestjs/common': INJECTION,
        '@nestjs/cqrs': ['CommandBus'],
        [OWN + '/core']: ['DomainException', 'DomainEvent'],
      },
    },
    {
      kind: 'adapter',
      scope: 'context',
      files: [
        CONTEXT + '/infrastructure/**/*.' + oneOf([...ADAPTER_ROLES, ...adapterRoles]) + '.ts',
        CONTEXT + '/prisma-*.repository.ts',
        CONTEXT + '/*.dispatcher.ts',
      ],
      hint: 'If this context owns the integration, add the package to contextVendors in project.map.mjs.',
      local: ['domain', 'contract', 'operation', 'application', 'adapter'],
      packages: [
        ...FOUNDATION,
        CONTRACTS_OF_CONTEXTS,
        OWN + '/infra/**',
        '@nestjs/{common,config,cqrs,bullmq}',
        QUERY_CONDITIONS,
        QUERY_VALUES,
        'bullmq',
        'zod',
        NODE,
      ],
      names: {
        '@nestjs/common': INJECTION,
        '@nestjs/cqrs': DISPATCH,
        [QUERY_CONDITIONS]: ['all', 'and', 'not', 'or'],
        [QUERY_VALUES]: ['param'],
      },
      vendors: contextVendors,
    },
    {
      kind: 'operation',
      scope: 'context',
      files: [CONTEXT + '/application/{commands,queries}/*.ts', CONTEXT + '/+([a-z0-9-]).ts'],
      hint: 'A handler calls a port. Declare the port in application/ports/ and implement it in infrastructure/.',
      local: ['domain', 'contract', 'operation', 'application'],
      packages: [
        ...FOUNDATION,
        CONTRACTS_OF_CONTEXTS,
        '@nestjs/common',
        '@nestjs/cqrs',
        DATABASE,
        ...PURE_PACKAGES,
      ],
      names: {
        '@nestjs/common': INJECTION,
        '@nestjs/cqrs': OPERATION,
        [DATABASE]: ['PrismaService'],
      },
    },
    {
      kind: 'application',
      scope: 'context',
      files: [CONTEXT + '/application/*.ts', CONTEXT + '/application/{dto,listeners,ports}/*.ts'],
      hint: 'An application file calls a port. Declare the port in application/ports/ and implement it in infrastructure/.',
      local: ['domain', 'contract', 'operation', 'application'],
      packages: [
        ...FOUNDATION,
        CONTRACTS_OF_CONTEXTS,
        '@nestjs/common',
        OWN + '/infra/auth',
        DATABASE,
        ...PURE_PACKAGES,
      ],
      names: { '@nestjs/common': INJECTION, [DATABASE]: ['PrismaService'] },
    },
    {
      kind: 'dto',
      scope: 'context',
      files: [CONTEXT + '/*.dto.ts', CONTEXT + '/presentation/dto/*.dto.ts'],
      hint: 'A DTO declares the shape of a request or a response.',
      local: ['domain', 'operation', 'application', 'dto'],
      packages: [...FOUNDATION, '@nestjs/swagger', 'class-validator', 'class-transformer'],
    },
    {
      kind: 'controller',
      scope: 'context',
      files: [CONTEXT + '/*.controller.ts', CONTEXT + '/presentation/controllers/*.controller.ts'],
      hint: 'A controller dispatches a command or a query through the bus.',
      local: ['domain', 'operation', 'application', 'dto', 'presentation'],
      packages: [
        ...FOUNDATION,
        OWN + '/infra/{auth,authorization}',
        '@nestjs/common',
        '@nestjs/cqrs',
        '@nestjs/swagger',
        '@nestjs/throttler',
        'fastify',
        'nestjs-cls',
      ],
      names: { '@nestjs/cqrs': DISPATCH },
    },
    {
      kind: 'presentation',
      scope: 'context',
      files: [CONTEXT + '/presentation/multipart/*.ts'],
      hint: 'A presentation helper translates HTTP input for a controller.',
      local: ['domain', 'operation', 'application', 'dto', 'presentation'],
      packages: [
        ...FOUNDATION,
        OWN + '/infra/auth',
        '@nestjs/common',
        '@fastify/multipart',
        'fastify',
        NODE,
      ],
    },
    {
      kind: 'module',
      scope: 'context',
      files: [CONTEXT + '/*.module.ts'],
      hint: 'A module only connects the parts of its own context.',
      local: [
        'domain',
        'contract',
        'listener',
        'adapter',
        'operation',
        'application',
        'controller',
        'module',
      ],
      packages: [OWN + '/shared', OWN + '/infra/**', '@nestjs/common', '@nestjs/bullmq'],
    },
  ];
}

function libraryKinds({ coreFolders, sharedFiles, infraFolders }) {
  const vendors = mergeNames(INFRA_FOLDERS, infraFolders);
  return [
    {
      kind: 'composition',
      scope: 'context',
      files: [
        COMPOSITION + '/{index,*.module}.ts',
        COMPOSITION + '/presentation/index.ts',
        COMPOSITION + '/presentation/controllers/*.controller.ts',
        COMPOSITION + '/presentation/dto/*.dto.ts',
      ],
      hint: 'A composition lib connects routes and dispatches. Move other work to the context that owns it.',
      local: ['composition'],
      packages: [
        ...FOUNDATION,
        OWN + '/infra/{auth,authorization}',
        ...CONTEXT_APIS,
        '@nestjs/common',
        '@nestjs/cqrs',
        '@nestjs/swagger',
        'class-transformer',
      ],
      names: { '@nestjs/cqrs': DISPATCH },
    },
    {
      kind: 'core',
      files: [
        'libs/core/src/index.ts',
        'libs/core/src/lib/' + oneOf([...CORE_FOLDERS, ...coreFolders]) + '/*.ts',
      ],
      hint: 'libs/core holds technical ports that every context uses.',
      local: ['core'],
      packages: [
        OWN + '/shared',
        '@nestjs/common',
        '@nestjs/cqrs',
        'nestjs-cls',
        '@opentelemetry/api',
        NODE,
      ],
      names: { '@nestjs/common': ['Inject', 'Injectable', 'Optional', 'OnModuleInit'] },
    },
    {
      kind: 'shared',
      files: [
        'libs/shared/src/index.ts',
        'libs/shared/src/lib/' + oneOf([...SHARED_FILES, ...sharedFiles]) + '.ts',
        'libs/shared/src/lib/permission-catalog/*.ts',
      ],
      hint: 'libs/shared holds pure functions and constants. It does not know a framework.',
      local: ['shared'],
      packages: ['zod', 'uuid', 'bullmq', NODE],
      names: { bullmq: ['JobsOptions'] },
    },
    {
      kind: 'contracts',
      files: ['libs/contracts/src/index.ts', 'libs/contracts/src/lib/**/*.ts'],
      hint: 'libs/contracts holds the shape of the HTTP API.',
      local: ['contracts'],
      packages: [
        OWN + '/shared',
        '@nestjs/common',
        '@nestjs/swagger',
        'class-validator',
        'class-transformer',
      ],
    },
    {
      kind: 'infra-root',
      files: ['libs/infra/src/index.ts'],
      hint: 'The root of the infra group publishes nothing.',
      local: [],
      packages: [],
    },
    {
      kind: 'infra',
      scope: 'folder',
      files: ['libs/infra/src/' + oneOf(Object.keys(vendors)) + '/**/*.ts'],
      hint: 'If this infra folder owns the integration, add the package to infraFolders in project.map.mjs.',
      local: ['infra'],
      packages: [
        ...FOUNDATION,
        OWN + '/infra/**',
        '@nestjs/{common,config,core,bullmq}',
        'nestjs-cls',
        'bullmq',
        'fastify',
        'zod',
        NODE,
      ],
      vendors,
    },
  ];
}

function appKinds({ apiFolders, workerApps }) {
  const processes = oneOf(['worker', 'scheduler', ...workerApps]);
  const workers = oneOf(['worker', ...workerApps]);
  return [
    {
      kind: 'env-schema',
      files: ['apps/' + oneOf(['api', 'worker', 'scheduler', ...workerApps]) + '/src/config/*.ts'],
      hint: 'An env schema only declares and validates variables.',
      local: ['env-schema', 'api'],
      packages: [OWN + '/shared', 'zod', NODE],
    },
    {
      kind: 'processor',
      files: ['apps/' + workers + '/src/app/processors/*.ts'],
      hint: 'A processor dispatches a command of the context that owns the data.',
      local: ['processor', 'env-schema'],
      packages: [
        OWN + '/{core,shared}',
        ...CONTEXT_APIS,
        OWN + '/infra/{mail,redis}',
        '@nestjs/{common,cqrs,config,bullmq}',
        'bullmq',
        'ioredis',
        'nestjs-cls',
        NODE,
      ],
      names: {
        '@nestjs/common': [...INJECTION, 'OnApplicationBootstrap'],
        '@nestjs/cqrs': ['CommandBus'],
      },
    },
    {
      kind: 'task',
      files: ['apps/scheduler/src/app/tasks/*.task.ts'],
      hint: 'A scheduled task keeps the schedule. Dispatch a command of the context that owns the data.',
      local: ['leadership'],
      packages: [
        ...CONTEXT_APIS,
        OWN + '/infra/{auth,database,messaging,redis}',
        '@nestjs/{common,cqrs,schedule}',
      ],
      names: {
        '@nestjs/common': [...INJECTION, 'OnApplicationBootstrap'],
        '@nestjs/cqrs': ['CommandBus'],
        [DATABASE]: ['DatabaseVacuumService', 'DatabaseHeartbeatService'],
      },
    },
    {
      kind: 'leadership',
      files: ['apps/scheduler/src/app/leadership/*.ts'],
      hint: 'Leadership decides which replica runs the scheduled tasks.',
      local: ['leadership', 'env-schema'],
      packages: [
        OWN + '/shared',
        OWN + '/infra/{database,messaging,redis}',
        '@nestjs/{common,config}',
        'ioredis',
      ],
    },
    {
      kind: 'process',
      files: [
        'apps/' + processes + '/src/{main,tracing}.ts',
        'apps/' + processes + '/src/app/app.module.ts',
      ],
      hint: 'The process of an app only connects modules.',
      local: ['process', 'env-schema', 'processor', 'task', 'leadership'],
      packages: [
        OWN + '/{core,shared}',
        ...CONTEXT_APIS,
        OWN + '/infra/**',
        '@nestjs/{common,config,core,cqrs,schedule}',
        'nestjs-cls',
        'nestjs-pino',
      ],
      names: { '@nestjs/common': ['Module', 'Logger'] },
    },
    {
      kind: 'migration',
      files: ['apps/migration/src/{main,lib/*}.ts'],
      hint: 'The migration app only runs prisma db migrate.',
      local: ['migration'],
      packages: [NODE],
    },
    {
      kind: 'api-dto',
      files: ['apps/api/src/**/dto/*.ts', 'apps/api/src/**/*.dto.ts'],
      hint: 'A DTO declares the shape of a request or a response.',
      local: ['api', 'api-dto'],
      packages: [
        ...FOUNDATION,
        '@nestjs/{common,graphql,swagger}',
        'class-validator',
        'class-transformer',
      ],
    },
    {
      kind: 'api',
      files: [
        'apps/api/src/{main,tracing}.ts',
        'apps/api/src/app/app.{module,controller}.ts',
        'apps/api/src/' + oneOf([...API_FOLDERS, ...apiFolders]) + '/**/*.ts',
      ],
      hint: 'The API app only knows HTTP, GraphQL and WebSocket. Put a business rule in a context.',
      local: ['api', 'api-dto', 'env-schema'],
      packages: [
        ...FOUNDATION,
        OWN + '/infra/**',
        ...CONTEXT_APIS,
        OWN + '/composition-*',
        '@nestjs/*',
        '@fastify/*',
        '@sentry/*',
        '@opentelemetry/api',
        '@bull-board/*',
        '@scalar/*',
        '@apiture/*',
        '@prometheus-io/client',
        '@socket.io/*',
        'socket.io',
        'nestjs-*',
        'better-auth',
        'fastify',
        'graphql',
        'mercurius',
        'bullmq',
        'ioredis',
        'pg',
        'rxjs',
        'proxy-addr',
        'reflect-metadata',
        'class-transformer',
        'zod',
        NODE,
      ],
    },
  ];
}

export function fileKindsOf(project) {
  const fileKinds = [...contextKinds(project), ...libraryKinds(project), ...appKinds(project)];
  return fileKinds.map((fileKind) => ({
    ...fileKind,
    packages: [...fileKind.packages, ...(project.packages[fileKind.kind] ?? [])],
  }));
}
