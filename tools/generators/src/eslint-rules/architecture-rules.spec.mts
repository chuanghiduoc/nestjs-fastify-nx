import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { architectureRules } from './architecture-rules.mjs';

const WORKSPACE_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CTX = 'libs/modules/src/orders';
const CONFIG_LOAD_TIMEOUT_MS = 60_000;

const isolated = new ESLint({
  cwd: WORKSPACE_ROOT,
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ['**/*.ts'],
      languageOptions: { parser: tseslint.parser },
      plugins: { '@typescript-eslint': tseslint.plugin },
    },
    ...architectureRules,
  ],
});

async function reportedRules(filePath: string, code: string): Promise<(string | null)[]> {
  const [result] = await isolated.lintText(code, { filePath: `${WORKSPACE_ROOT}${filePath}` });
  return result.messages.map(({ ruleId }) => ruleId);
}

const IMPORTS = 'no-restricted-imports';
const SYNTAX = 'no-restricted-syntax';

const REJECTED: [string, string, string, string][] = [
  [
    'Prisma in a domain file',
    `${CTX}/domain/entities/order.entity.ts`,
    "import { PrismaService } from '@nestjs-fastify-nx/infra/database';",
    IMPORTS,
  ],
  [
    'NestJS in a domain file',
    `${CTX}/domain/entities/order.entity.ts`,
    "import { Injectable } from '@nestjs/common';",
    IMPORTS,
  ],
  [
    'the application layer in a domain file',
    `${CTX}/domain/entities/order.entity.ts`,
    "import { x } from '../../application/orders';",
    IMPORTS,
  ],
  [
    'the infrastructure layer in a handler',
    `${CTX}/application/commands/create-order.ts`,
    "import { x } from '../../infrastructure/repositories/prisma-order.repository';",
    IMPORTS,
  ],
  [
    'an HTTP exception in a handler',
    `${CTX}/application/commands/create-order.ts`,
    "import { NotFoundException } from '@nestjs/common';",
    IMPORTS,
  ],
  [
    'an HTTP exception in a flat operation file',
    `${CTX}/create-order.ts`,
    "import { ConflictException } from '@nestjs/common';",
    IMPORTS,
  ],
  [
    'an HTTP exception in libs/core',
    'libs/core/src/lib/errors/order.ts',
    "import { HttpException } from '@nestjs/common';",
    IMPORTS,
  ],
  [
    'a queue in a command handler',
    `${CTX}/application/commands/create-order.ts`,
    "import { InjectQueue } from '@nestjs/bullmq';",
    IMPORTS,
  ],
  [
    'an event emitter in a flat operation file',
    `${CTX}/create-order.ts`,
    "import { EventEmitter2 } from '@nestjs/event-emitter';",
    IMPORTS,
  ],
  [
    'object storage in a listener',
    `${CTX}/application/listeners/order-created.listener.ts`,
    "import { S3Service } from '@nestjs-fastify-nx/infra/storage';",
    IMPORTS,
  ],
  [
    'a mail client in a flat listener',
    `${CTX}/order-created.listener.ts`,
    "import { createTransport } from 'nodemailer';",
    IMPORTS,
  ],
  [
    'an HTTP call in a listener',
    `${CTX}/order-created.listener.ts`,
    "class L { async handle() { await fetch('https://carrier.example'); } }",
    SYNTAX,
  ],
  [
    'the in-memory event bus in a handler',
    `${CTX}/application/commands/create-order.ts`,
    "import { EventBus } from '@nestjs/cqrs';",
    IMPORTS,
  ],
  [
    'Swagger in an application DTO',
    `${CTX}/application/dto/order.dto.ts`,
    "import { ApiProperty } from '@nestjs/swagger';",
    IMPORTS,
  ],
  [
    'class-validator in a port',
    `${CTX}/order-repository.port.ts`,
    "import { IsString } from 'class-validator';",
    IMPORTS,
  ],
  [
    'Swagger in an infra adapter',
    'libs/infra/src/redis/lib/redis.ts',
    "import { ApiProperty } from '@nestjs/swagger';",
    IMPORTS,
  ],
  [
    'the database in a controller',
    `${CTX}/presentation/controllers/orders.controller.ts`,
    "import { PrismaService } from '@nestjs-fastify-nx/infra/database';",
    IMPORTS,
  ],
  [
    'a repository in a flat controller',
    `${CTX}/orders.controller.ts`,
    "import { PrismaOrderRepository } from './prisma-order.repository';",
    IMPORTS,
  ],
  [
    'a handler injected in a controller',
    `${CTX}/orders.controller.ts`,
    'class C { constructor(private readonly h: CreateOrderHandler) {} }',
    SYNTAX,
  ],
  [
    'SQL from a string in a repository',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'class R { f(sql: string) { return this.prisma.writeTarget().$queryRawUnsafe(sql); } }',
    SYNTAX,
  ],
  [
    'SQL from a string in the database folder',
    'libs/infra/src/database/lib/orders.ts',
    'class R { f(sql: string) { return this.client.$executeRawUnsafe(sql); } }',
    SYNTAX,
  ],
  [
    'an SQL fragment from a string',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'const column = Prisma.raw(name);',
    SYNTAX,
  ],
  [
    'an SQL fragment built outside the statement',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'const filter = Prisma.sql`AND "status" = ${status}`;',
    SYNTAX,
  ],
  [
    'an SQL fragment built in the database folder',
    'libs/infra/src/database/lib/orders.ts',
    'const list = Prisma.join(ids);',
    SYNTAX,
  ],
  [
    'an SQL object passed to $queryRaw',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'class R { f(statement: Sql) { return this.prisma.writeTarget().$queryRaw(statement); } }',
    SYNTAX,
  ],
  [
    'an SQL object passed to $executeRaw',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'class R { f(statement: Sql) { return this.prisma.writeTarget().$executeRaw(statement); } }',
    SYNTAX,
  ],
  ['a wildcard export in a barrel', `${CTX}/index.ts`, "export * from './create-order';", SYNTAX],
  [
    'a handler in a barrel under another name',
    `${CTX}/index.ts`,
    "export { CreateOrderHandler as CreateOrder } from './create-order';",
    SYNTAX,
  ],
  [
    'an exported repository class',
    `${CTX}/orders.module.ts`,
    '@Module({ exports: [PrismaOrderRepository] }) class M {}',
    SYNTAX,
  ],
  [
    'an exported handler class',
    `${CTX}/orders.module.ts`,
    '@Module({ exports: [CreateOrderHandler] }) class M {}',
    SYNTAX,
  ],
  [
    'module exports kept in a variable',
    `${CTX}/orders.module.ts`,
    'const shared = [ORDER_REPOSITORY]; @Module({ exports: shared }) class M {}',
    SYNTAX,
  ],
  [
    'module exports spread from a variable',
    `${CTX}/orders.module.ts`,
    'const shared = [ORDER_REPOSITORY]; @Module({ exports: [...shared] }) class M {}',
    SYNTAX,
  ],
  [
    'an HTTP client in a listener of the infrastructure folder',
    `${CTX}/infrastructure/listeners/order.listener.ts`,
    "import axios from 'axios';",
    IMPORTS,
  ],
  [
    'an HTTP call through globalThis in a listener',
    `${CTX}/order-created.listener.ts`,
    "class L { async handle() { await globalThis.fetch('https://carrier.example'); } }",
    SYNTAX,
  ],
  [
    'an HTTP client in a file outside infrastructure',
    `${CTX}/track-parcel.ts`,
    "import axios from 'axios';",
    IMPORTS,
  ],
  [
    'an HTTP call in a file outside infrastructure',
    `${CTX}/track-parcel.ts`,
    "export const track = () => fetch('https://carrier.example');",
    SYNTAX,
  ],
  [
    'an HTTP client in a controller',
    `${CTX}/orders.controller.ts`,
    "import axios from 'axios';",
    IMPORTS,
  ],
  [
    'a repository adapter in a flat operation file',
    `${CTX}/create-order.ts`,
    "import { PrismaOrderRepository } from './prisma-order.repository';",
    IMPORTS,
  ],
  [
    'a dynamic import in a handler',
    `${CTX}/application/commands/create-order.ts`,
    "const load = () => import('bullmq');",
    SYNTAX,
  ],
  [
    'a dynamic import in a scheduled task',
    'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
    "const load = () => import('bullmq');",
    SYNTAX,
  ],
  [
    'a boolean flag that can be undefined',
    'libs/shared/src/lib/orders.ts',
    'function f(id: string, includeDeleted: boolean | undefined) {}',
    SYNTAX,
  ],
  [
    'all path parameters in one object',
    `${CTX}/orders.controller.ts`,
    'class C { f(@Param() params: { id: string }) {} }',
    SYNTAX,
  ],
  [
    'a cron in a context',
    `${CTX}/purge-orders.ts`,
    "class S { @Cron('0 3 * * *') purge() {} }",
    SYNTAX,
  ],
  [
    'a cron in the API',
    'apps/api/src/orders.ts',
    "class S { @Cron('0 3 * * *') purge() {} }",
    SYNTAX,
  ],
  [
    'a cron in the scheduler outside a task file',
    'apps/scheduler/src/app/tasks/orders.ts',
    "class S { @Cron('0 3 * * *') purge() {} }",
    SYNTAX,
  ],
  [
    'an interval in a task file',
    'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
    'class S { @Interval(1000) purge() {} }',
    SYNTAX,
  ],
  [
    'the database in a composition lib',
    'libs/composition/admin/src/orders.service.ts',
    "import { PrismaService } from '@nestjs-fastify-nx/infra/database';",
    IMPORTS,
  ],
  [
    'a boolean flag in a function',
    'libs/shared/src/lib/orders.ts',
    'function f(id: string, includeDeleted: boolean) {}',
    SYNTAX,
  ],
  [
    'an optional boolean flag in a method',
    `${CTX}/create-order.ts`,
    'class S { f(id: string, includeDeleted?: boolean) {} }',
    SYNTAX,
  ],
  [
    'a boolean flag with a default',
    'apps/api/src/orders.ts',
    'const f = (id: string, includeDeleted = false) => id;',
    SYNTAX,
  ],
  [
    'a boolean flag in a port',
    `${CTX}/order-repository.port.ts`,
    'interface P { find(id: string, includeDeleted: boolean): Promise<Order>; }',
    SYNTAX,
  ],
  [
    'an exported repository token',
    `${CTX}/orders.module.ts`,
    '@Module({ exports: [ORDER_REPOSITORY] }) class M {}',
    SYNTAX,
  ],
  [
    'a handler in a barrel',
    `${CTX}/index.ts`,
    "export { CreateOrderHandler } from './create-order';",
    SYNTAX,
  ],
  [
    'a repository in a barrel',
    `${CTX}/index.ts`,
    "export { ORDER_REPOSITORY } from './order-repository.port';",
    SYNTAX,
  ],
  [
    'a bare UUID pipe',
    `${CTX}/orders.controller.ts`,
    "class C { f(@Param('id', ParseUUIDPipe) id: string) {} }",
    SYNTAX,
  ],
  [
    'a UUID pipe of any version',
    `${CTX}/orders.controller.ts`,
    "class C { f(@Param('id', new ParseUUIDPipe()) id: string) {} }",
    SYNTAX,
  ],
  [
    'an id parameter without a pipe',
    `${CTX}/orders.controller.ts`,
    "class C { f(@Param('orderId') id: string) {} }",
    SYNTAX,
  ],
  [
    'the user read from the request',
    `${CTX}/orders.controller.ts`,
    'class C { f(@Req() req: FastifyRequest & { user: U }) {} }',
    SYNTAX,
  ],
  [
    'redaction with a serializer',
    `${CTX}/orders.dto.ts`,
    'class D { @Exclude() secret!: string; }',
    SYNTAX,
  ],
  [
    'a field that a namespace decorator hides',
    `${CTX}/orders.dto.ts`,
    'class D { @transformer.Expose() secret!: string; }',
    SYNTAX,
  ],
  [
    'an interceptor that hides fields',
    `${CTX}/orders.controller.ts`,
    "import { ClassSerializerInterceptor } from '@nestjs/common'; const i = new ClassSerializerInterceptor(reflector);",
    SYNTAX,
  ],
  ['a negative total', `${CTX}/list-orders.ts`, 'const page = { totalCount: -1 };', SYNTAX],
  [
    'a regular expression for a UUID',
    `${CTX}/domain/entities/order.entity.ts`,
    'const ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;',
    SYNTAX,
  ],
  [
    'a regular expression with a UUID inside it',
    `${CTX}/orders.dto.ts`,
    'const KEY = /^orders\\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.pdf$/;',
    SYNTAX,
  ],
  [
    'a regular expression with a repeated group of a UUID',
    `${CTX}/orders.dto.ts`,
    'const NAME = /^order-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;',
    SYNTAX,
  ],
  [
    'a regular expression for the characters of a UUID',
    `${CTX}/orders.dto.ts`,
    'const ORDER_ID = /^[0-9a-f-]{36}$/i;',
    SYNTAX,
  ],
  [
    'a regular expression for an integer',
    'apps/api/src/orders.ts',
    'const isQuantity = (value: string) => /^\\d+$/.test(value);',
    SYNTAX,
  ],
  [
    'a regular expression for a signed integer',
    'libs/shared/src/lib/quantity.ts',
    'const QUANTITY = /^-?[0-9]+$/;',
    SYNTAX,
  ],
  [
    'a raw client in an app after the general rules',
    'apps/api/src/orders.ts',
    "class C { f(@Param('id') id: string) {} }",
    SYNTAX,
  ],
  [
    'an application layer in a composition lib',
    'libs/composition/admin/src/application/orders.ts',
    'export const x = 1;',
    SYNTAX,
  ],
  [
    'a domain layer in a composition lib',
    'libs/composition/admin/src/domain/orders.ts',
    'export const x = 1;',
    SYNTAX,
  ],
  [
    'five parameters',
    'libs/shared/src/lib/orders.ts',
    'function f(a: A, b: B, c: C, d: D, e: E) {}',
    'max-params',
  ],
  [
    'five injected dependencies',
    `${CTX}/create-order.ts`,
    'class H { constructor(private a: A, private b: B, private c: C, private d: D, private e: E) {} }',
    'max-params',
  ],
  [
    'four nested blocks',
    'apps/api/src/orders.ts',
    'function f() { if (a) { for (const b of c) { try { if (d) { g(); } } finally { h(); } } } }',
    'max-depth',
  ],
  [
    'a function longer than fifty lines',
    'libs/infra/src/redis/lib/redis.ts',
    `function f() {\n${'  g();\n'.repeat(50)}}`,
    'max-lines-per-function',
  ],
  [
    'a nested ternary',
    'apps/worker/src/orders.ts',
    'const x = a ? b : c ? d : e;',
    'no-nested-ternary',
  ],
  [
    'an assignment to a parameter',
    `${CTX}/create-order.ts`,
    'function f(total: number) { total = 1; }',
    'no-param-reassign',
  ],
  ['a console call', `${CTX}/create-order.ts`, "console.log('x');", 'no-console'],
  ['a TODO', `${CTX}/create-order.ts`, '// TODO: later', 'no-warning-comments'],
  [
    'a suppressed type error',
    `${CTX}/create-order.ts`,
    '// @ts-expect-error because of the library\nconst x: string = 1;',
    '@typescript-eslint/ban-ts-comment',
  ],
  [
    'the console in the migration CLI',
    'apps/migration/src/main.ts',
    "console.log('x');",
    'no-console',
  ],
  [
    'a Swagger decorator in an infra controller',
    'libs/infra/src/storage/lib/orders.controller.ts',
    "import { ApiProperty } from '@nestjs/swagger';",
    IMPORTS,
  ],
  [
    'a REST route that does not declare its access',
    `${CTX}/orders.controller.ts`,
    "@Controller('orders') class C { @Get() list() {} }",
    SYNTAX,
  ],
  [
    'a GraphQL operation that does not declare its access',
    'apps/api/src/graphql/resolvers/order.resolver.ts',
    '@Resolver() class R { @Query(() => Order) order() {} }',
    SYNTAX,
  ],
  [
    'class-validator in a controller',
    `${CTX}/presentation/controllers/orders.controller.ts`,
    "import { IsString } from 'class-validator';",
    IMPORTS,
  ],
  [
    'the database in a scheduled task',
    'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
    "import { PrismaService } from '@nestjs-fastify-nx/infra/database';",
    IMPORTS,
  ],
  [
    'a queue in a scheduled task',
    'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
    "import { Queue } from 'bullmq';",
    IMPORTS,
  ],
  [
    'the storage in a scheduled task',
    'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
    "import { STORAGE_PORT } from '@nestjs-fastify-nx/core';",
    IMPORTS,
  ],
  [
    'the storage port in a listener',
    `${CTX}/application/listeners/order.listener.ts`,
    "import { STORAGE_PORT } from '@nestjs-fastify-nx/core';",
    IMPORTS,
  ],
  [
    'the mailer in a listener',
    `${CTX}/application/listeners/order.listener.ts`,
    "import { MailAdapter } from '@nestjs-fastify-nx/infra/mail';",
    IMPORTS,
  ],
  [
    'a framework in libs/shared',
    'libs/shared/src/lib/order.ts',
    "import { Injectable } from '@nestjs/common';",
    IMPORTS,
  ],
  [
    'class-validator in an app outside its DTO files',
    'apps/worker/src/app/processors/order.processor.ts',
    "import { IsString } from 'class-validator';",
    IMPORTS,
  ],
  [
    'an HTTP exception in the worker',
    'apps/worker/src/app/processors/order.processor.ts',
    "import { NotFoundException } from '@nestjs/common';",
    IMPORTS,
  ],
  [
    'a log with the message before the fields',
    `${CTX}/create-order.ts`,
    "class C { f(err: Error) { this.logger.error('Order failed', err); } }",
    SYNTAX,
  ],
  [
    'the text of an error inside a log message',
    `${CTX}/create-order.ts`,
    'class C { f(err: unknown) { this.logger.warn(`Order failed: ${(err as Error).message}`); } }',
    SYNTAX,
  ],
  [
    'an error wrapped only to add context',
    `${CTX}/create-order.ts`,
    "try { f(); } catch (err) { throw new Error('Order failed', { cause: err }); }",
    SYNTAX,
  ],
  [
    'a rule disabled inline',
    `${CTX}/create-order.ts`,
    "// eslint-disable-next-line no-console\nconsole.log('x');",
    'no-console',
  ],
];

const COMPOSITION = 'libs/composition/admin/src';

REJECTED.push(
  ...[
    `${CTX}/create-order.ts`,
    `${CTX}/orders.controller.ts`,
    `${CTX}/presentation/multipart/read.ts`,
    `${CTX}/order-created.listener.ts`,
    `${CTX}/orders.module.ts`,
    `${CTX}/index.ts`,
    `${COMPOSITION}/orders.module.ts`,
    `${COMPOSITION}/presentation/controllers/orders.controller.ts`,
  ].flatMap((filePath) =>
    ['pg', '@prisma/client', 'ioredis'].map((source): [string, string, string, string] => [
      `${source} in ${filePath}`,
      filePath,
      `import client from '${source}';`,
      IMPORTS,
    ]),
  ),
  ...['pg', 'pg-pool', '@prisma/adapter-pg'].map((source): [string, string, string, string] => [
    `${source} in an adapter`,
    `${CTX}/prisma-order.repository.ts`,
    `import client from '${source}';`,
    IMPORTS,
  ]),
  ...[
    "import axios from 'axios';",
    "import { InjectQueue } from '@nestjs/bullmq';",
    "import type { Queue } from 'bullmq';",
    "import { EventBus } from '@nestjs/cqrs';",
    "import { S3Service } from '@nestjs-fastify-nx/infra/storage';",
  ].map((code): [string, string, string, string] => [
    `in a composition lib: ${code}`,
    `${COMPOSITION}/presentation/controllers/orders.controller.ts`,
    code,
    IMPORTS,
  ]),
  [
    'an HTTP call in a composition lib',
    `${COMPOSITION}/orders.service.ts`,
    "export const track = () => fetch('https://carrier.example');",
    SYNTAX,
  ],
  ...[
    "import { STORAGE_PORT } from '@nestjs-fastify-nx/core';",
    "import { InjectQueue } from '@nestjs/bullmq';",
  ].map((code): [string, string, string, string] => [
    `in the scheduler outside a task: ${code}`,
    'apps/scheduler/src/app/orders/orders.service.ts',
    code,
    IMPORTS,
  ]),
  [
    'a server-sent events route that does not declare its access',
    `${CTX}/orders.controller.ts`,
    "@Controller('orders') class C { @Sse('stream') stream() {} }",
    SYNTAX,
  ],
);

const ACCEPTED: [string, string, string][] = [
  [
    'shared packages in a domain file',
    `${CTX}/domain/entities/order.entity.ts`,
    "import { createHash } from 'node:crypto';\nimport { DomainException } from '@nestjs-fastify-nx/core';\nimport { Money } from '../value-objects/money.vo';",
  ],
  [
    'PrismaService in a handler, for its transaction',
    `${CTX}/application/commands/create-order.ts`,
    "import { PrismaService } from '@nestjs-fastify-nx/infra/database';",
  ],
  [
    'a queue in a listener',
    `${CTX}/application/listeners/order.listener.ts`,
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
    'an HTTP exception in a presentation adapter',
    `${CTX}/presentation/multipart/read.ts`,
    "import { BadRequestException } from '@nestjs/common';",
  ],
  [
    'a version 7 UUID pipe',
    `${CTX}/orders.controller.ts`,
    "class C { f(@Param('id', new ParseUUIDPipe({ version: '7' })) id: string) {} }",
  ],
  [
    'a regular expression for a name of this system',
    `${CTX}/domain/entities/order.entity.ts`,
    'const ORDER_CODE = /^ord-[a-z]{3}-\\d+$/;',
  ],
  [
    'the TypeScript utility type Exclude',
    `${CTX}/domain/entities/order.entity.ts`,
    "type OpenOrder = Exclude<Order, { status: 'closed' }>;",
  ],
  [
    'the request without the user',
    `${CTX}/orders.controller.ts`,
    'class C { f(@Req() req: FastifyRequest) {} }',
  ],
  [
    'a published port token',
    `${CTX}/orders.module.ts`,
    '@Module({ exports: [ORDER_DIRECTORY_PORT] }) class M {}',
  ],
  [
    'an HTTP client in an infrastructure adapter',
    `${CTX}/infrastructure/carriers/http-carrier.adapter.ts`,
    "import axios from 'axios';\nexport const ping = () => fetch('https://carrier.example');",
  ],
  [
    'a Redis client in an infrastructure adapter',
    `${CTX}/infrastructure/redis-order-cache.adapter.ts`,
    "import type Redis from 'ioredis';",
  ],
  [
    'the lease and the transaction client of the scheduler leadership',
    'apps/scheduler/src/app/leadership/orders.service.ts',
    "import type Redis from 'ioredis';\nimport { PrismaService } from '@nestjs-fastify-nx/infra/database';",
  ],
  [
    'a composition controller that dispatches',
    `${COMPOSITION}/presentation/controllers/orders.controller.ts`,
    "import { QueryBus } from '@nestjs/cqrs';\nimport { ApiOkResponse } from '@nestjs/swagger';",
  ],
  [
    'a gateway message, which the handshake authenticates',
    'apps/api/src/websocket/orders.gateway.ts',
    "@WebSocketGateway() class G { @SubscribeMessage('ping') ping() {} }",
  ],
  [
    'the repository adapter in the module that binds it',
    `${CTX}/orders.module.ts`,
    "import { PrismaOrderRepository } from './prisma-order.repository';",
  ],
  [
    'a cron in a task file',
    'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
    "class S { @Cron('0 3 * * *') purge() {} }",
  ],
  [
    'an interval that each API replica runs',
    'apps/api/src/common/metrics/order.collector.ts',
    'class S { @Interval(1000) collect() {} }',
  ],
  [
    'a dynamic import in the API',
    'apps/api/src/common/swagger/orders.ts',
    "const load = () => import('esm-only');",
  ],
  [
    'a boolean field of a command',
    `${CTX}/set-order-status.ts`,
    'class SetOrderStatusCommand { constructor(readonly enabled: boolean) {} }',
  ],
  [
    'four parameters and three nested blocks',
    `${CTX}/create-order.ts`,
    'function f(a: A, b: B, c: C, d: D) { if (a) { for (const e of b) { if (e) { g(); } } } }',
  ],
  [
    'a long callback in a spec',
    `${CTX}/create-order.spec.ts`,
    `describe('x', () => {\n${'  it();\n'.repeat(60)}});`,
  ],
  [
    'the process streams in the migration CLI',
    'apps/migration/src/main.ts',
    "process.stdout.write('x');",
  ],
  ...['Public()', "Roles('ADMIN')", "RequirePermission('order:read')", 'AnySignedInCaller()'].map(
    (access): [string, string, string] => [
      `a route that declares @${access}`,
      `${CTX}/orders.controller.ts`,
      `@Controller('orders') class C { @Get() @${access} list() {} }`,
    ],
  ),
  [
    'a route of a controller that declares its access',
    'apps/api/src/common/health/orders.controller.ts',
    "@Public() @Controller('orders') class C { @Get() list(@Query() query: ListQuery) {} }",
  ],
  [
    'a scheduled task that dispatches a command',
    'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
    "import { CommandBus } from '@nestjs/cqrs';\nimport { PurgeOrdersCommand } from '@nestjs-fastify-nx/modules/orders';\nimport { DatabaseVacuumService } from '@nestjs-fastify-nx/infra/database';",
  ],
  [
    'a log with the fields before the message',
    `${CTX}/create-order.ts`,
    "class C { f(err: Error) { this.logger.error({ err }, 'Order failed'); this.logger.log('Done'); } }",
  ],
  [
    'decorators in a GraphQL DTO of the API',
    'apps/api/src/graphql/dto/order.args.ts',
    "import { IsString } from 'class-validator';",
  ],
];

describe('architecture rules', () => {
  it.each(REJECTED)('reject %s', async (_name, filePath, code, ruleId) => {
    expect(await reportedRules(filePath, code)).toContain(ruleId);
  });

  it.each(ACCEPTED)('accept %s', async (_name, filePath, code) => {
    expect(await reportedRules(filePath, code)).toEqual([]);
  });
});

describe('the workspace ESLint config', () => {
  const workspace = new ESLint({ cwd: WORKSPACE_ROOT });
  const files = new Set([...REJECTED, ...ACCEPTED].map(([, filePath]) => filePath));

  async function configOf(eslint: ESLint, filePath: string): Promise<Linter.Config> {
    const config = (await eslint.calculateConfigForFile(`${WORKSPACE_ROOT}${filePath}`)) as
      Linter.Config | undefined;
    if (!config) throw new Error(`ESLint ignores ${filePath}.`);
    return config;
  }

  beforeAll(() => configOf(workspace, REJECTED[0][1]), CONFIG_LOAD_TIMEOUT_MS);

  it.each([...files])('keeps every architecture rule for %s', async (filePath) => {
    const [actual, expected] = await Promise.all([
      configOf(workspace, filePath),
      configOf(isolated, filePath),
    ]);
    expect(actual.rules).toMatchObject(expected.rules ?? {});
    expect(actual.linterOptions?.noInlineConfig).toBe(true);
  });
});
