import { unwiredCode } from './wiring.mjs';

const MODULE = 'libs/modules/src/orders/orders.module.ts';
const LISTENERS_MODULE = 'libs/modules/src/orders/orders-listeners.module.ts';
const LISTENER = 'libs/modules/src/orders/order-paid.listener.ts';
const PROCESSOR = 'apps/worker/src/app/processors/order.processor.ts';
const QUEUES = 'libs/shared/src/lib/queue-names.ts';
const API = 'apps/api/src/app/app.module.ts';
const WORKER = 'apps/worker/src/app/app.module.ts';
const SCHEDULER = 'apps/scheduler/src/app/app.module.ts';
const CODEGEN_APP = 'apps/api/src/common/swagger/codegen-app.module.ts';

const WIRED = new Map([
  [MODULE, '@Module({}) export class OrdersModule {}'],
  [
    LISTENERS_MODULE,
    '@Module({ providers: [OrderPaidListener] }) export class OrdersListenersModule {}',
  ],
  [LISTENER, 'export class OrderPaidListener {}'],
  [QUEUES, "export const QUEUE_NAMES = {\n  ORDER_EXPORT: 'order-export',\n} as const;"],
  [PROCESSOR, '@Processor(QUEUE_NAMES.ORDER_EXPORT, {}) export class OrderProcessor {}'],
  [API, '@Module({ imports: [OrdersModule] }) export class AppModule {}'],
  [
    SCHEDULER,
    '@Module({ imports: [OutboxRelayModule, OrdersListenersModule] }) export class AppModule {}',
  ],
  [WORKER, '@Module({ providers: [OrderProcessor] }) export class AppModule {}'],
]);

function changed(...entries: [string, string][]): Map<string, string> {
  return new Map([...WIRED, ...entries]);
}

describe('unwiredCode', () => {
  it('accepts a module, a listener and a queue that an app runs', () => {
    expect(unwiredCode(WIRED)).toEqual([]);
  });

  it('accepts a module that an app reaches through another module', () => {
    const composition = 'libs/composition/admin/src/admin.module.ts';
    const sources = changed(
      [API, '@Module({ imports: [AdminModule] }) export class AppModule {}'],
      [composition, '@Module({ imports: [OrdersModule] }) export class AdminModule {}'],
    );

    expect(unwiredCode(sources)).toEqual([]);
  });

  it.each([
    ['no module imports', [API, 'export class AppModule {}']],
    [
      'only the module for the API specification imports',
      [CODEGEN_APP, '@Module({ imports: [OrdersModule] }) export class CodegenAppModule {}'],
    ],
    ['only a spec uses', ['libs/modules/src/orders/orders.spec.ts', 'new OrdersModule();']],
    ['only a comment names', [API, '// OrdersModule\nexport class AppModule {}']],
    [
      'an app imports but does not use',
      [API, "import { OrdersModule } from '@app/orders';\nexport class AppModule {}"],
    ],
  ] as [string, [string, string]][])('reports a context module that %s', (_name, entry) => {
    const sources = changed([API, 'export class AppModule {}'], entry);

    expect(unwiredCode(sources)).toEqual([expect.stringContaining('OrdersModule')]);
  });

  it('reports a listener that no module provides', () => {
    const sources = changed([LISTENERS_MODULE, 'export class OrdersListenersModule {}']);

    expect(unwiredCode(sources)).toEqual([expect.stringContaining('OrderPaidListener')]);
  });

  it('reports a listener that runs only in an app without the outbox relay', () => {
    const sources = changed(
      [
        API,
        '@Module({ imports: [OrdersModule, OrdersListenersModule] }) export class AppModule {}',
      ],
      [SCHEDULER, '@Module({ imports: [OutboxRelayModule] }) export class AppModule {}'],
    );

    expect(unwiredCode(sources)).toEqual([expect.stringContaining('OrderPaidListener')]);
  });

  it('reports a listener that only another app provides', () => {
    const sources = changed(
      [SCHEDULER, '@Module({ imports: [OutboxRelayModule] }) export class AppModule {}'],
      [
        WORKER,
        '@Module({ imports: [OrdersListenersModule], providers: [OrderProcessor] }) export class AppModule {}',
      ],
    );

    expect(unwiredCode(sources)).toEqual([expect.stringContaining('OrderPaidListener')]);
  });

  it('accepts a listener in an app that reaches the outbox relay through another module', () => {
    const sources = changed(
      [
        SCHEDULER,
        '@Module({ imports: [RelayModule, OrdersListenersModule] }) export class AppModule {}',
      ],
      [
        'apps/scheduler/src/app/relay.module.ts',
        '@Module({ imports: [OutboxRelayModule] }) export class RelayModule {}',
      ],
    );

    expect(unwiredCode(sources)).toEqual([]);
  });

  it('reports a scheduled task that no module provides', () => {
    const sources = changed([
      'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
      'export class OrderCleanupTask {}',
    ]);

    expect(unwiredCode(sources)).toEqual([expect.stringContaining('OrderCleanupTask')]);
  });

  it('reports a queue when only a queue with a longer name has a processor', () => {
    const sources = changed([
      QUEUES,
      "export const QUEUE_NAMES = {\n  ORDER: 'order',\n  ORDER_EXPORT: 'order-export',\n} as const;",
    ]);

    expect(unwiredCode(sources)).toEqual([expect.stringMatching(/processes ORDER,/)]);
  });

  it.each([
    ['has no processor', [PROCESSOR, '']],
    ['has a processor that no app provides', [WORKER, 'export class AppModule {}']],
  ] as [string, [string, string]][])('reports a queue that %s', (_name, entry) => {
    expect(unwiredCode(changed(entry))).toEqual([expect.stringContaining('ORDER_EXPORT')]);
  });
});
