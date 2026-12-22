#!/usr/bin/env node
// Reads the `docker compose config --format json` model on stdin, normalizes the output so
// `docker stack deploy` accepts it on modern Docker (29.x+):
//   - depends_on map → list (Swarm only takes short-form)
//   - cpus / mem values stay as strings
//   - published ports stay as integers
//   - unset command / entrypoint is omitted (the JSON model writes null)
//
// Why this exists: compose.swarm.yml uses `!override` to convert depends_on
// to list form for Swarm, but `docker compose config` (and Docker 29.x's
// stack parser) drop the tag and re-merge as the original map. Re-canonicalise
// in JS. JSON in and out keeps this free of npm packages, so a Swarm manager
// needs only Node to run it.
import * as fs from 'node:fs';

function readComposeModel() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    console.error(
      'swarmify-compose: stdin is not JSON. Pipe "docker compose ... config --format json" into it.',
    );
    process.exit(1);
  }
}

const doc = readComposeModel();

// Top-level keys Swarm rejects (compose adds `name` from COMPOSE_PROJECT_NAME).
delete doc.name;
delete doc.version;

for (const svc of Object.values(doc.services ?? {})) {
  if (!svc || typeof svc !== 'object') continue;
  for (const key of ['command', 'entrypoint']) {
    if (svc[key] === null) delete svc[key];
  }
  if (svc.depends_on && typeof svc.depends_on === 'object' && !Array.isArray(svc.depends_on)) {
    svc.depends_on = Object.keys(svc.depends_on);
  }

  const { cpus, mem_limit: memory } = svc;
  if (cpus != null || memory != null) {
    svc.deploy ??= {};
    svc.deploy.resources ??= {};
    svc.deploy.resources.limits = {
      ...(cpus != null && { cpus }),
      ...(memory != null && { memory }),
      ...svc.deploy.resources.limits,
    };
    delete svc.cpus;
    delete svc.mem_limit;
  }

  for (const quota of ['limits', 'reservations']) {
    const resources = svc.deploy?.resources?.[quota];
    if (resources?.cpus != null) resources.cpus = String(resources.cpus);
  }

  for (const port of svc.ports ?? []) {
    if (port && typeof port === 'object' && /^\d+$/.test(String(port.published))) {
      port.published = Number(port.published);
      delete port.host_ip;
    }
  }
}

process.stdout.write(`${JSON.stringify(doc, null, 2)}\n`);
