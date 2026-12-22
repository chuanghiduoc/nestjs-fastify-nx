import { misplacedSharedExports } from './shared-exports.mjs';

const BARREL = "export { alpha, type AlphaInput } from './lib/alpha';\n";

function importOf(name: string): string {
  return `import {\n  ${name},\n} from '@nestjs-fastify-nx/shared';`;
}

describe('misplacedSharedExports', () => {
  it('accepts an export that two contexts use', () => {
    const sources = new Map([
      ['libs/modules/src/orders/create-order.ts', importOf('alpha')],
      ['libs/modules/src/stock/reserve-stock.ts', importOf('alpha')],
    ]);
    expect(misplacedSharedExports(BARREL, sources)).toEqual([]);
  });

  it('accepts an export that one app or one infra folder uses', () => {
    const sources = new Map([['libs/infra/src/redis/lib/client.ts', importOf('alpha')]]);
    expect(misplacedSharedExports(BARREL, sources)).toEqual([]);
  });

  it('reports an export that only one context uses', () => {
    const sources = new Map([
      ['libs/modules/src/orders/create-order.ts', importOf('alpha')],
      ['libs/modules/src/orders/cancel-order.ts', importOf('alpha as first')],
    ]);
    expect(misplacedSharedExports(BARREL, sources)).toEqual([
      'alpha: only libs/modules/src/orders uses it. Move it to that context.',
    ]);
  });

  it('reports an export that no other project uses', () => {
    const sources = new Map([['libs/shared/src/lib/beta.ts', importOf('alpha')]]);
    expect(misplacedSharedExports(BARREL, sources)).toEqual([
      'alpha: no other project uses it. Remove it from the barrel.',
    ]);
  });
});
