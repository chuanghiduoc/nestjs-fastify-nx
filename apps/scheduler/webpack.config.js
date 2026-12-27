const { nodeAppConfig } = require('../../tools/webpack/node-app-config');

// pino loads the 'pino-pretty' transport at runtime, so webpack does not see it.
module.exports = nodeAppConfig(__dirname, {
  devRuntimeDependencies: ['pino-pretty'],
  excludedRuntimeDependencies: ['prisma'],
});
