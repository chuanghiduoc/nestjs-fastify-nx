const { nodeAppConfig } = require('../../tools/webpack/node-app-config');

// Swagger's converter and pino-pretty are dev-only devDependencies that load at runtime, so
// webpack does not see them.
module.exports = nodeAppConfig(__dirname, {
  devRuntimeDependencies: ['@apiture/openapi-down-convert', 'pino-pretty'],
  excludedRuntimeDependencies: ['prisma'],
});
