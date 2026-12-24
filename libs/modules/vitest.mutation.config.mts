import { defineConfig } from 'vitest/config';
import { createVitestConfig } from '../../vitest.shared';

const { test } = createVitestConfig({
  name: 'modules',
  rootDir: 'libs/modules',
  integrationTests: true,
  testTimeout: 60_000,
  hookTimeout: 60_000,
});

export default defineConfig({
  test: {
    ...test,
    include: [`src/${process.env['MUTATION_CONTEXT']}/**/*.spec.ts`],
    exclude: ['src/**/infrastructure/dispatchers/*.integration.spec.ts'],
  },
});
