const ENV_SCHEMA_FILE =
  /^(apps\/[^/]+\/src\/config\/env\.validation|libs\/shared\/src\/lib\/env-schema)\.ts$/;
const DECLARED_NAME = /^\s+([A-Z][A-Z0-9_]*):/gm;
const ENV_READ = /\b(?:intEnv|positiveIntEnv|boolEnv)\(\s*'([A-Z][A-Z0-9_]*)'/g;
const TEST_FILE = /\.(spec|e2e-spec)\.m?ts$/;

function namesIn(text, pattern) {
  return [...text.matchAll(pattern)].map(([, name]) => name);
}

export function undeclaredEnvReads(sources) {
  const files = [...sources].filter(([path]) => !TEST_FILE.test(path));
  const declared = new Set(
    files
      .filter(([path]) => ENV_SCHEMA_FILE.test(path))
      .flatMap(([, text]) => namesIn(text, DECLARED_NAME)),
  );
  return files.flatMap(([path, text]) =>
    [...new Set(namesIn(text, ENV_READ))]
      .filter((name) => !declared.has(name))
      .map(
        (name) =>
          `${path}: ${name} is not in an env schema. A wrong value would silently use the default.`,
      ),
  );
}
