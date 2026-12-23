import ts from 'typescript';

const APP_ROOT = /^(apps\/[^/]+\/)src\/app\/app\.module\.ts$/;
const LIBRARY = 'libs/';
const MODULE_FILE = /\.module\.ts$/;
const CONTEXT_MODULE = /^libs\/modules\/src\/.+\.module\.ts$/;
const LISTENER_FILE = /^libs\/modules\/src\/.+\.listener\.ts$/;
const TASK_FILE = /^apps\/[^/]+\/src\/app\/tasks\/.+\.task\.ts$/;
const PROCESSOR_FILE = /^apps\/[^/]+\/src\/.+\.processor\.ts$/;
const QUEUE_NAMES_FILE = 'libs/shared/src/lib/queue-names.ts';
const QUEUE_NAMES = /QUEUE_NAMES = \{([^}]*)\}/;
const QUEUE_KEY = /^\s*([A-Z][A-Z0-9_]*):/gm;
const PROCESSED_QUEUE = /@Processor\(\s*QUEUE_NAMES\.([A-Z][A-Z0-9_]*)/g;
const EXPORTED_CLASS = /export class (\w+)/g;
const OUTBOX_RELAY = 'OutboxRelayModule';

function classesOf(text) {
  return [...text.matchAll(EXPORTED_CLASS)].map(([, name]) => name);
}

function classesIn(sources, pattern) {
  return [...sources]
    .filter(([path]) => pattern.test(path))
    .flatMap(([path, text]) => classesOf(text).map((name) => ({ name, path, text })));
}

function namesUsedIn(text) {
  const names = new Set();
  function visit(node) {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile('module.ts', text, ts.ScriptTarget.Latest));
  return names;
}

function namesReachedFrom(root, modules) {
  const reached = new Set();
  const pending = [root];
  while (pending.length > 0) {
    for (const name of namesUsedIn(pending.pop())) {
      if (reached.has(name)) continue;
      reached.add(name);
      if (modules.has(name)) pending.push(modules.get(name));
    }
  }
  return reached;
}

function namesReachedByEachApp(sources) {
  const modules = classesIn(sources, MODULE_FILE).filter(({ path }) => !APP_ROOT.test(path));
  return [...sources].flatMap(([rootPath, root]) => {
    const app = APP_ROOT.exec(rootPath)?.[1];
    if (!app) return [];
    const visible = modules.filter(({ path }) => path.startsWith(LIBRARY) || path.startsWith(app));
    return [namesReachedFrom(root, new Map(visible.map(({ name, text }) => [name, text])))];
  });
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

function unreachedTasks(sources, reached) {
  return classesIn(sources, TASK_FILE)
    .filter(({ name }) => !reached.has(name))
    .map(({ name, path }) => `${path}: no module provides ${name}, so its schedule never runs.`);
}

function queuesWithoutProcessor(sources, reached) {
  const [, declared = ''] = QUEUE_NAMES.exec(sources.get(QUEUE_NAMES_FILE) ?? '') ?? [];
  const processed = new Set(
    classesIn(sources, PROCESSOR_FILE)
      .filter(({ name }) => reached.has(name))
      .flatMap(({ text }) => [...text.matchAll(PROCESSED_QUEUE)].map(([, key]) => key)),
  );
  return [...declared.matchAll(QUEUE_KEY)]
    .map(([, key]) => key)
    .filter((key) => !processed.has(key))
    .map((key) => `${QUEUE_NAMES_FILE}: no app processes ${key}, so its jobs stay in Redis.`);
}

export function unwiredCode(sources) {
  const reachedByApp = namesReachedByEachApp(sources);
  const reached = new Set(reachedByApp.flatMap((names) => [...names]));
  const reachedByRelay = new Set(
    reachedByApp.filter((names) => names.has(OUTBOX_RELAY)).flatMap((names) => [...names]),
  );
  return [
    ...unreachedModules(sources, reached),
    ...unreachedListeners(sources, reachedByRelay),
    ...unreachedTasks(sources, reached),
    ...queuesWithoutProcessor(sources, reached),
  ];
}
