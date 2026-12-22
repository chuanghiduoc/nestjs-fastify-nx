import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';

const FIXTURE_ROOT = fileURLToPath(new URL('./table-ownership', import.meta.url));

export function fixtureFile(relativePath: string): string {
  return join(FIXTURE_ROOT, relativePath);
}

export function typedRuleTester(): RuleTester {
  return new RuleTester({
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: {
          allowDefaultProject: [
            'libs/modules/src/*/*.ts',
            'libs/infra/src/*/*.ts',
            'apps/*/src/*.ts',
          ],
          defaultProject: 'tsconfig.fixture.json',
        },
        tsconfigRootDir: FIXTURE_ROOT,
      },
    },
  });
}
