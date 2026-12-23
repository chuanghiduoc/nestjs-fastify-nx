const APP_ROOT = /^apps\/[^/]+\/src\/app\/app\.module\.ts$/;
const MODULE_FILE = /\.module\.ts$/;
const CONTEXT_MODULE = /^libs\/modules\/src\/.+\.module\.ts$/;
const LISTENER_FILE = /^libs\/modules\/src\/.+\.listener\.ts$/;
const PROCESSOR_FILE = /^apps\/[^/]+\/src\/.+\.processor\.ts$/;
const QUEUE_NAMES_FILE = 'libs/shared/src/lib/queue-names.ts';
const QUEUE_NAMES = /QUEUE_NAMES = \{([^}]*)\}/;
const QUEUE_KEY = /^\s*([A-Z][A-Z0-9_]*):/gm;
const EXPORTED_CLASS = /export class (\w+)/g;
const CLASS_NAME = /\b[A-Z]\w+/g;
const OUTBOX_RELAY = 'OutboxRelayModule';

function classesOf(text) {
  return [...text.matchAll(EXPORTED_CLASS)].map(([, name]) => name);
}

function classesIn(sources, pattern) {
  return [...sources]
    .filter(([path]) => pattern.test(path))
    .flatMap(([path, text]) => classesOf(text).map((name) => ({ name, path, text })));
}

function namesReachedFrom(roots, modules) {
  const reached = new Set();
  const pending = [...roots];
  while (pending.length > 0) {
    for (const name of pending.pop().match(CLASS_NAME) ?? []) {
      if (reached.has(name)) continue;
      reached.add(name);
      if (modules.has(name)) pending.push(modules.get(name));
    }
  }
  return reached;
}

function unreachedModules(sources, reached) {
  return classesIn(sources, CONTEXT_MODULE)
    .filter(({ name }) => !reached.has(name))
    .map(({ name, path }) => `${path}: no app imports ${name}, so its code never runs.`);
}

function unreachedListeners(sources, reached) {
  return classesIn(sources, LISTENER_FILE)
    .filter(({ name }) => !reached.has(name))
    .map(
      ({ name, path }) =>
        `${path}: the app that runs ${OUTBOX_RELAY} does not provide ${name}, so it receives no event.`,
    );
}

function queuesWithoutProcessor(sources, reached) {
  const [, declared = ''] = QUEUE_NAMES.exec(sources.get(QUEUE_NAMES_FILE) ?? '') ?? [];
  const processors = classesIn(sources, PROCESSOR_FILE).filter(({ name }) => reached.has(name));
  return [...declared.matchAll(QUEUE_KEY)]
    .map(([, key]) => key)
    .filter((key) => !processors.some(({ text }) => text.includes(`@Processor(QUEUE_NAMES.${key}`)))
    .map((key) => `${QUEUE_NAMES_FILE}: no app processes ${key}, so its jobs stay in Redis.`);
}

export function unwiredCode(sources) {
  const modules = new Map(classesIn(sources, MODULE_FILE).map(({ name, text }) => [name, text]));
  const roots = [...sources].filter(([path]) => APP_ROOT.test(path)).map(([, text]) => text);
  const relayRoots = roots.filter((text) => text.includes(OUTBOX_RELAY));
  const reached = namesReachedFrom(roots, modules);
  return [
    ...unreachedModules(sources, reached),
    ...unreachedListeners(sources, namesReachedFrom(relayRoots, modules)),
    ...queuesWithoutProcessor(sources, reached),
  ];
}
