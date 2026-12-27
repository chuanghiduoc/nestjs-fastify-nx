import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { fileKindRules } from './file-kinds.mjs';
import { PROJECT, type ProjectMap } from './project.map.mjs';

const WORKSPACE_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CTX = 'libs/modules/src/orders';
const UPLOAD = 'libs/modules/src/upload';
const USERS = 'libs/modules/src/users';
const COMPOSITION = 'libs/composition/admin/src';
const TASK = 'apps/scheduler/src/app/tasks/order-cleanup.task.ts';
const OPERATION = `${CTX}/application/commands/create-order.ts`;
const ADAPTER = `${CTX}/infrastructure/carriers/http-carrier.adapter.ts`;
const LISTENER = `${CTX}/application/listeners/order.listener.ts`;
const CONTROLLER = `${CTX}/orders.controller.ts`;

const DEPENDENCY = 'boundaries/dependencies';
const UNKNOWN_FILE = 'architecture/known-file';

const EMPTY_PROJECT: ProjectMap = {
  contextVendors: {},
  infraFolders: {},
  packages: {},
  adapterRoles: [],
  apiFolders: [],
  coreFolders: [],
  sharedFiles: [],
  workerApps: [],
  contractEdges: {},
  infraEdges: {},
  tableOwners: {},
  tablesWithoutRls: {},
  tableGrants: [],
  frozenMigrations: {},
};

function linterFor(project: Partial<ProjectMap>) {
  const eslint = new ESLint({
    cwd: WORKSPACE_ROOT,
    overrideConfigFile: true,
    overrideConfig: [
      { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
      ...fileKindRules({ ...EMPTY_PROJECT, ...project }),
    ],
  });
  return async (filePath: string, code: string): Promise<(string | null)[]> => {
    const [result] = await eslint.lintText(code, { filePath: `${WORKSPACE_ROOT}${filePath}` });
    return result.messages.map(({ ruleId }) => ruleId);
  };
}

const importOf = (source: string) => `import x from '${source}';`;

const REJECTED: [string, string, string][] = [
  ...[
    'stripe',
    'mongodb',
    'kafkajs',
    'axios',
    'pg',
    '@prisma/orm-postgres/runtime',
    'ioredis',
    'node:fs',
    '@nestjs-fastify-nx/infra/database',
  ].map((source): [string, string, string] => [
    `${source} in a handler`,
    OPERATION,
    importOf(source),
  ]),
  ...['stripe', 'nodemailer', 'ioredis', '@nestjs-fastify-nx/infra/storage'].map(
    (source): [string, string, string] => [`${source} in a listener`, LISTENER, importOf(source)],
  ),
  ...['stripe', 'class-validator', '@nestjs-fastify-nx/infra/database'].map(
    (source): [string, string, string] => [
      `${source} in a controller`,
      CONTROLLER,
      importOf(source),
    ],
  ),
  ...['stripe', 'pg', '@prisma/orm-family-sql/errors'].map((source): [string, string, string] => [
    `${source} in an adapter of a context that does not declare it`,
    ADAPTER,
    importOf(source),
  ]),
  ...['@nestjs/bullmq', 'stripe', '@nestjs-fastify-nx/infra/database'].map(
    (source): [string, string, string] => [
      `${source} in a composition controller`,
      `${COMPOSITION}/presentation/controllers/orders.controller.ts`,
      importOf(source),
    ],
  ),
  ...['bullmq', 'stripe', '@nestjs-fastify-nx/core'].map((source): [string, string, string] => [
    `${source} in a scheduled task`,
    TASK,
    importOf(source),
  ]),
  [
    'the database in an application service',
    `${CTX}/application/order-totals.ts`,
    importOf('@nestjs-fastify-nx/infra/database'),
  ],
  ['NestJS in a domain file', `${CTX}/domain/order.ts`, importOf('@nestjs/common')],
  ['class-validator in a port', `${CTX}/order.port.ts`, importOf('class-validator')],
  [
    'Swagger in an application DTO',
    `${CTX}/application/dto/order.dto.ts`,
    importOf('@nestjs/swagger'),
  ],
  ['a framework in libs/shared', 'libs/shared/src/lib/id.ts', importOf('@nestjs/common')],
  ['an SDK in libs/core', 'libs/core/src/lib/domain/order.ts', importOf('stripe')],
  [
    'an undeclared package in an infra folder',
    'libs/infra/src/redis/lib/redis.ts',
    importOf('stripe'),
  ],
  [
    'the database in a queue processor',
    'apps/worker/src/app/processors/order.processor.ts',
    importOf('@nestjs-fastify-nx/infra/database'),
  ],
  [
    'an HTTP exception in a handler',
    OPERATION,
    "import { NotFoundException } from '@nestjs/common';",
  ],
  [
    'an HTTP exception in libs/core',
    'libs/core/src/lib/errors/order.ts',
    "import { HttpException } from '@nestjs/common';",
  ],
  ['the in-memory event bus in a handler', OPERATION, "import { EventBus } from '@nestjs/cqrs';"],
  [
    'the object storage port in a listener',
    LISTENER,
    "import { STORAGE_PORT } from '@nestjs-fastify-nx/core';",
  ],
  [
    'the raw database service in a scheduled task',
    TASK,
    "import { PrismaService } from '@nestjs-fastify-nx/infra/database';",
  ],
  ['a type-only import', OPERATION, "import type { Stripe } from 'stripe';"],
  ['a dynamic import', OPERATION, "export const load = () => import('stripe');"],
  [
    'an adapter in a handler',
    `${UPLOAD}/application/commands/confirm-upload.ts`,
    importOf('../../infrastructure/repositories/prisma-stored-file.repository'),
  ],
  [
    'an adapter in a controller',
    `${UPLOAD}/presentation/controllers/upload.controller.ts`,
    importOf('../../infrastructure/repositories/prisma-stored-file.repository'),
  ],
  [
    'the application layer in a domain file',
    `${UPLOAD}/domain/stored-file-status.ts`,
    importOf('../application/upload-limits'),
  ],
  [
    'a file of another context',
    `${UPLOAD}/application/commands/confirm-upload.ts`,
    importOf('../../../users/application/user-errors'),
  ],
];

const UNKNOWN_PATHS = [
  `${CTX}/helpers/format-order.ts`,
  `${CTX}/orders.service.ts`,
  `${CTX}/jwt.guard.ts`,
  `${CTX}/orders.gateway.ts`,
  `${CTX}/infrastructure/repositories/order-rules.ts`,
  `${COMPOSITION}/application/orders.ts`,
  `${COMPOSITION}/domain/orders.ts`,
  'libs/core/src/lib/orders/order.port.ts',
  'libs/shared/src/lib/order-status.ts',
  'libs/infra/src/stripe/index.ts',
  'apps/api/src/orders/orders.controller.ts',
  'apps/scheduler/src/app/orders/orders.service.ts',
  'apps/billing/src/main.ts',
];

const ACCEPTED: [string, string, string][] = [
  [
    'shared packages in a domain file',
    `${CTX}/domain/entities/order.entity.ts`,
    "import { createHash } from 'node:crypto';\nimport { DomainException } from '@nestjs-fastify-nx/core';",
  ],
  [
    'the transaction port in a handler',
    OPERATION,
    "import { TRANSACTION_PORT } from '@nestjs-fastify-nx/core';\nimport { Inject } from '@nestjs/common';",
  ],
  [
    'a queue in a listener',
    LISTENER,
    "import { InjectQueue } from '@nestjs/bullmq';\nimport { OnEvent } from '@nestjs/event-emitter';",
  ],
  [
    'a queue in a dispatcher',
    `${CTX}/infrastructure/dispatchers/bullmq-order.dispatcher.ts`,
    "import { InjectQueue } from '@nestjs/bullmq';",
  ],
  [
    'decorators in a flat DTO',
    `${CTX}/orders.dto.ts`,
    "import { ApiProperty } from '@nestjs/swagger';\nimport { IsString } from 'class-validator';",
  ],
  [
    'an HTTP exception in a presentation helper',
    `${CTX}/presentation/multipart/read.ts`,
    "import { BadRequestException } from '@nestjs/common';",
  ],
  [
    'the adapter in the module that binds it',
    `${UPLOAD}/upload.module.ts`,
    importOf('./infrastructure/repositories/prisma-stored-file.repository'),
  ],
  [
    'a module of infra in the scheduler module',
    'apps/scheduler/src/app/app.module.ts',
    "import { StorageModule } from '@nestjs-fastify-nx/infra/storage';",
  ],
  [
    'a scheduled task that dispatches a command',
    TASK,
    "import { CommandBus } from '@nestjs/cqrs';\nimport { PurgeOrdersCommand } from '@nestjs-fastify-nx/modules/orders';",
  ],
  [
    'the operators of a query in a repository',
    `${USERS}/infrastructure/repositories/prisma-user.repository.ts`,
    "import { or } from '@prisma/orm-postgres/orm-client';\nimport { param } from '@prisma/orm-postgres/runtime';",
  ],
  [
    'the contract of its own context in an adapter that implements a published port',
    `${USERS}/infrastructure/repositories/prisma-user.repository.ts`,
    importOf('../../contract'),
  ],
  ...[
    ['an adapter', ADAPTER],
    ['a queue processor', 'apps/worker/src/app/processors/order.processor.ts'],
    ['a scheduled task', TASK],
    ['the module of an app', 'apps/worker/src/app/app.module.ts'],
    ['the API', 'apps/api/src/websocket/order.gateway.ts'],
    ['a composition controller', `${COMPOSITION}/presentation/controllers/orders.controller.ts`],
  ].map(([name, filePath]): [string, string, string] => [
    `the contract of another context in ${name}`,
    filePath,
    importOf('@nestjs-fastify-nx/modules/users/contract'),
  ]),
  ['a spec', `${CTX}/helpers/format-order.spec.ts`, importOf('stripe')],
  ['a test double in testing/', `${CTX}/testing/fake-order-repository.ts`, importOf('stripe')],
];

describe('the file kinds of the boilerplate', () => {
  const lint = linterFor({});

  it.each(REJECTED)('refuse %s', async (_name, filePath, code) => {
    expect(await lint(filePath, code)).toEqual([DEPENDENCY]);
  });

  it.each(UNKNOWN_PATHS)('refuse the unknown file %s', async (filePath) => {
    expect(await lint(filePath, 'export const x = 1;')).toEqual([UNKNOWN_FILE]);
  });

  it.each(ACCEPTED)('accept %s', async (_name, filePath, code) => {
    expect(await lint(filePath, code)).toEqual([]);
  });
});

describe('the declarations of a project', () => {
  const lint = linterFor({
    contextVendors: { orders: ['stripe'] },
    infraFolders: { 'platforms/acme': ['axios'] },
    packages: { dto: ['validator'] },
    adapterRoles: ['connector'],
    apiFolders: ['mcp'],
    coreFolders: ['realtime'],
    sharedFiles: ['calendar/*'],
    workerApps: ['report-worker'],
  });

  it.each([
    ['a vendor in an adapter of the context that declares it', ADAPTER, importOf('stripe')],
    [
      'a package in the infra folder that declares it',
      'libs/infra/src/platforms/acme/lib/acme.client.ts',
      importOf('axios'),
    ],
    [
      'the infra folder of a platform in an adapter',
      ADAPTER,
      importOf('@nestjs-fastify-nx/infra/platforms/acme'),
    ],
    ['a package that a kind declares', `${CTX}/orders.dto.ts`, importOf('validator')],
    [
      'a role of an adapter',
      `${CTX}/infrastructure/adapters/acme/acme.connector.ts`,
      importOf('zod'),
    ],
    ['a folder of the API', 'apps/api/src/mcp/tools/orders.ts', importOf('@nestjs/cqrs')],
    ['a folder of libs/core', 'libs/core/src/lib/realtime/realtime.port.ts', ''],
    ['a file of libs/shared', 'libs/shared/src/lib/calendar/orders.ts', ''],
    ['a worker app', 'apps/report-worker/src/app/processors/clip.processor.ts', importOf('bullmq')],
  ])('open %s', async (_name, filePath, code) => {
    expect(await lint(filePath, code)).toEqual([]);
  });

  it.each([
    ['the vendor in a handler of the same context', OPERATION],
    [
      'the vendor in an adapter of another context',
      `${UPLOAD}/infrastructure/scanners/clamd-malware-scanner.adapter.ts`,
    ],
  ])('do not open %s', async (_name, filePath) => {
    expect(await lint(filePath, importOf('stripe'))).toEqual([DEPENDENCY]);
  });

  it.each([
    { packages: { operation: ['*'] } },
    { packages: { operation: ['@*/*'] } },
    { contextVendors: { orders: ['**'] } },
    { infraFolders: { '*': [] } },
    { apiFolders: ['**'] },
    { adapterRoles: ['*'] },
    { apiFolders: ['mcp,**'] },
    { coreFolders: ['realtime/**'] },
    { packages: { operation: ['stripe,*'] } },
  ])('cannot open everything with a wildcard: %j', (project) => {
    expect(() => fileKindRules({ ...EMPTY_PROJECT, ...project })).toThrow(/must name each entry/);
  });
});

it('a package that a project adds to an infra folder keeps the packages of that folder', async () => {
  const lint = linterFor({ infraFolders: { storage: ['axios'] } });
  const code = "import { S3Client } from '@aws-sdk/client-s3';\nimport axios from 'axios';";

  expect(await lint('libs/infra/src/storage/lib/acme-storage.adapter.ts', code)).toEqual([]);
});

describe('project.map.mjs', () => {
  it('compiles with the declarations of this project', () => {
    expect(() => fileKindRules(PROJECT)).not.toThrow();
  });
});
