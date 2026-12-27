// @nx/webpack injects swc-loader without a `jsc.target`, so swc falls back to its
// es3/es5 default and downlevels every `class` into an ES5 `_super.call(this)` shim.
// That breaks any class extending a NATIVE es-class from node_modules (which webpack
// never transpiles) — e.g. `WorkerHost`/`QueueEventsHost` from @nestjs/bullmq throw
// "Class constructor X cannot be invoked without 'new'" at DI instantiation.
// Pin the target to es2024 (matching tsconfig.base) so classes stay native and `super()`
// stays a real `super` call. Runs AFTER NxAppWebpackPlugin, which has already pushed the
// swc-loader rule onto compiler.options.module.rules synchronously inside its apply().
class SwcTargetPlugin {
  apply(compiler) {
    for (const rule of compiler.options.module?.rules ?? []) {
      if (!rule?.loader?.includes('swc-loader')) continue;
      rule.options ??= {};
      rule.options.jsc ??= {};
      rule.options.jsc.target = 'es2024';
    }
  }
}

module.exports = { SwcTargetPlugin };
