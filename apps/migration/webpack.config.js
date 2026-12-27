const { nodeAppConfig } = require('../../tools/webpack/node-app-config');

// The Prisma CLI and seed.mjs run in child processes, so webpack cannot discover these imports.
module.exports = nodeAppConfig(__dirname, {
  additionalRuntimeDependencies: [
    'prisma',
    '@prisma/orm-family-sql',
    '@prisma/orm-framework',
    '@prisma/orm-postgres',
    '@prisma/orm-target-postgres',
    '@prisma/orm-toolchain',
    'better-auth',
    'pg',
    'temporal-polyfill',
  ],
});
