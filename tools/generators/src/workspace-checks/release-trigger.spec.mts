import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const WORKFLOW = resolve(import.meta.dirname, '../../../../.github/workflows/release.yml');

describe('release.yml', () => {
  it('starts only when a workflow of main calls it, so no pushed tag publishes an image', () => {
    const triggers = /^on:\r?\n((?: {2}.*\r?\n|\r?\n)+)/m.exec(readFileSync(WORKFLOW, 'utf8'))?.[1];
    const events = [...(triggers ?? '').matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name);

    expect(events).toEqual(['workflow_call']);
  });
});
