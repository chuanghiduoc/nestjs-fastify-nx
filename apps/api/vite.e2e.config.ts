import { defineConfig } from 'vitest/config';
import { E2E_ENVIRONMENT } from './e2e/e2e-environment';

export default defineConfig({
  // Test-file resolution (include, globalSetup) is anchored to this dir so it works
  // regardless of the shell cwd. The app itself resolves i18n/asset paths from
  // process.cwd(), which must stay the workspace root — the e2e target runs from
  // there (no `cwd` override), matching how the app runs under nx serve / prod.
  root: __dirname,
  test: {
    globals: true,
    environment: 'node',
    include: ['e2e/**/*.e2e-spec.ts'],
    env: E2E_ENVIRONMENT,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    isolate: false,
    pool: 'forks',
    reporters: ['default'],
    // Boot Postgres + Redis once for the entire e2e run; each spec calls
    // databaseCleaner.truncateAll() in beforeEach to maintain isolation.
    globalSetup: ['./e2e/global-setup.ts'],
  },
});
