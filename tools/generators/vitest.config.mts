import { defineVitestConfig } from '../../vitest.shared';

export default defineVitestConfig({
  name: 'tools-generators',
  rootDir: 'tools/generators',
  testTimeout: 30_000,
});
