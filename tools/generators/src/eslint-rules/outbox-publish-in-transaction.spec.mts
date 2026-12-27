import rule from './outbox-publish-in-transaction.mjs';
import { fixtureFile, typedRuleTester } from './__fixtures__/typed-rule-tester.mjs';

const FILE = fixtureFile('libs/modules/src/feature-flags/sample.ts');

function handler(body: string): string {
  return `import type { EventPublisherPort, PrismaService, TransactionPort } from '../../../../ports';
export class Handler {
  constructor(
    private readonly prisma: PrismaService,
    private readonly database: TransactionPort,
    private readonly outbox: EventPublisherPort,
    private readonly terms: { publish(id: string): Promise<void> },
    private readonly queue: { transaction<R>(fn: () => Promise<R>): Promise<R> },
  ) {}
  async run(): Promise<void> {
    void this.prisma;
    void this.database;
    void this.terms;
    void this.queue;
    ${body}
  }
}
`;
}

const errors = [{ messageId: 'outsideTransaction' }];

typedRuleTester().run('libs-groups/outbox-publish-in-transaction', rule, {
  valid: [
    {
      name: 'one event in the transaction of the change',
      code: handler(
        'await this.prisma.transaction(async () => { await this.outbox.publish({}); });',
      ),
      filename: FILE,
    },
    {
      name: 'one event in a transaction through the port',
      code: handler(
        'await this.database.transaction(async () => { await this.outbox.publish({}); });',
      ),
      filename: FILE,
    },
    {
      name: 'an event in a loop of the transaction',
      code: handler(
        'await this.prisma.transaction(async () => { await Promise.all([1].map(() => this.outbox.publish({}))); });',
      ),
      filename: FILE,
    },
    {
      name: 'a publish method of another type',
      code: handler("await this.terms.publish('t');"),
      filename: FILE,
    },
  ],
  invalid: [
    {
      name: 'an event after the transaction',
      code: handler(
        'await this.prisma.transaction(async () => undefined); await this.outbox.publish({});',
      ),
      filename: FILE,
      errors,
    },
    {
      name: 'many events without a transaction',
      code: handler('await this.outbox.publishAll([{}]);'),
      filename: FILE,
      errors,
    },
    {
      name: 'an event through an alias of the publisher',
      code: handler('const { outbox } = this; await outbox.publish({});'),
      filename: FILE,
      errors,
    },
    {
      name: 'an event in the transaction of another service',
      code: handler(
        'await this.queue.transaction(async () => { await this.outbox.publish({}); });',
      ),
      filename: FILE,
      errors,
    },
  ],
});
