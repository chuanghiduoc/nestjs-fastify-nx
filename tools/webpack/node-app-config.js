const { basename, join } = require('node:path');
const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { SwcTargetPlugin } = require('./swc-target-plugin');
const {
  DeploymentArtifactsPlugin,
  ProductionSourceMapPlugin,
} = require('./deployment-artifacts-plugin');

const isProduction = process.env.NODE_ENV === 'production';

function nodeAppConfig(appRoot, { devRuntimeDependencies = [], ...artifacts } = {}) {
  const nxAppPlugin = new NxAppWebpackPlugin({
    target: 'node',
    compiler: 'swc',
    main: './src/main.ts',
    tsConfig: './tsconfig.app.json',
    assets: ['./src/assets'],
    optimization: false,
    outputHashing: 'none',
    generatePackageJson: true,
    runtimeDependencies: ['tslib', ...(isProduction ? [] : devRuntimeDependencies)],
    sourceMap: true,
  });
  return {
    output: {
      path: join(__dirname, '../../dist/apps', basename(appRoot)),
      clean: true,
      ...(!isProduction && { devtoolModuleFilenameTemplate: '[absolute-resource-path]' }),
    },
    plugins: [
      nxAppPlugin,
      new SwcTargetPlugin(),
      new ProductionSourceMapPlugin(),
      new DeploymentArtifactsPlugin(nxAppPlugin, artifacts),
    ],
  };
}

module.exports = { nodeAppConfig };
