import { defineVitestConfig } from '../../vitest.shared';

export default defineVitestConfig({
  name: 'worker',
  rootDir: 'apps/worker',
  integrationTests: true,
  testTimeout: 60_000,
  hookTimeout: 60_000,
});
