const context = process.env.MUTATION_CONTEXT;

export default {
  packageManager: 'pnpm',
  plugins: ['@stryker-mutator/vitest-runner'],
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.mutation.config.mts', related: false },
  inPlace: true,
  mutate: [
    `src/${context}/**/*.ts`,
    '!src/**/*.spec.ts',
    '!src/**/in-memory-*.ts',
    '!src/**/testing/**',
    '!src/**/index.ts',
    '!src/**/*.module.ts',
    '!src/**/*.dto.ts',
    '!src/**/*.controller.ts',
  ],
  concurrency: 4,
  timeoutMS: 30_000,
  reporters: ['clear-text', 'json'],
  jsonReporter: { fileName: `reports/mutation-${context}.json` },
};
