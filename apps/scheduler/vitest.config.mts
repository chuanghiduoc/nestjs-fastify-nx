import { defineVitestConfig } from '../../vitest.shared';

export default defineVitestConfig({
  name: 'scheduler',
  rootDir: 'apps/scheduler',
  integrationTests: true,
  testTimeout: 60_000,
  hookTimeout: 60_000,
});
