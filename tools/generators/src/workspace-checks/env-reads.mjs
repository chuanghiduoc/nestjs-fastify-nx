const APP_SCHEMA_FILE = /^(apps\/[^/]+)\/src\/config\/env\.validation\.ts$/;
const SHARED_SCHEMA_FILE = /^libs\/shared\/src\/lib\/(?:.+\/)?(?:[a-z0-9-]+-)?env-schema\.ts$/;
const DECLARED_NAME = /^\s+([A-Z][A-Z0-9_]*):/gm;
const HELPER_READ =
  /\b(?:intEnv|positiveIntEnv|boolEnv|stringEnv)\(\s*(?<quote>['"`])(?<name>[A-Z][A-Z0-9_]*)\k<quote>/g;
const DIRECT_READ =
  /\bprocess\.env(?:\??\.([A-Z][A-Z0-9_]*)\b|(?:\?\.)?\[\s*(['"`])([A-Z][A-Z0-9_]*)\2\s*\])/g;
const CONFIG_READ =
  /\b\w*[cC]onfig(?:Service)?\s*\.(?:get|getOrThrow)(?:<[^>]*>)?\(\s*(?<quote>['"`])(?<name>[A-Z][A-Z0-9_]*)\k<quote>/g;
const DESTRUCTURED_READ = /\{([^{}]*)\}\s*=\s*process\.env\b/g;
const DESTRUCTURED_NAME = /(?:^|,)\s*([A-Z][A-Z0-9_]*)/g;
const TEST_FILE = /\.(spec|e2e-spec)\.m?ts$/;
const APP_FOLDER = /^(apps\/[^/]+)\/src\//;
const LIB_THAT_AN_APP_RUNS = /^libs\/(?!(?:testing|api-client)\/)(?:[^/]+\/)+src\//;

function namesIn(text, pattern) {
  return [...text.matchAll(pattern)].map(({ groups, 1: name }) => groups?.name ?? name);
}

function directReads(text) {
  return [
    ...[...text.matchAll(DIRECT_READ)].map(([, member, , key]) => member ?? key),
    ...namesIn(text, CONFIG_READ),
    ...namesIn(text, DESTRUCTURED_READ).flatMap((names) => namesIn(names, DESTRUCTURED_NAME)),
  ];
}

function declaredNames(files) {
  const shared = new Set(
    [...files]
      .filter(([path]) => SHARED_SCHEMA_FILE.test(path))
      .flatMap(([, text]) => namesIn(text, DECLARED_NAME)),
  );
  const byApp = new Map();
  for (const [path, text] of files) {
    const app = APP_SCHEMA_FILE.exec(path)?.[1];
    if (app) byApp.set(app, new Set([...shared, ...namesIn(text, DECLARED_NAME)]));
  }
  const anywhere = new Set([...shared, ...[...byApp.values()].flatMap((names) => [...names])]);
  return { byApp, anywhere };
}

function readsOf(path, text, { byApp }) {
  const app = APP_FOLDER.exec(path)?.[1];
  const runsWithSchema = app ? byApp.has(app) : LIB_THAT_AN_APP_RUNS.test(path);
  const reads = namesIn(text, HELPER_READ);
  return new Set(runsWithSchema ? [...reads, ...directReads(text)] : reads);
}

function schemaFor(path, { byApp, anywhere }) {
  return byApp.get(APP_FOLDER.exec(path)?.[1]) ?? anywhere;
}

export function undeclaredEnvReads(sources) {
  const files = new Map([...sources].filter(([path]) => !TEST_FILE.test(path)));
  const declared = declaredNames(files);
  return [...files].flatMap(([path, text]) =>
    [...readsOf(path, text, declared)]
      .filter((name) => !schemaFor(path, declared).has(name))
      .map(
        (name) =>
          `${path}: ${name} is not in an env schema. A wrong value would silently use the default.`,
      ),
  );
}
