import type { ChangelogChange } from 'nx/release/changelog-renderer';
import ChangelogRenderer from './changelog-renderer.mjs';

type RendererConfig = ConstructorParameters<typeof ChangelogRenderer>[0];

const conventionalCommitsConfig: RendererConfig['conventionalCommitsConfig'] = {
  useCommitScope: true,
  types: {
    feat: { semverBump: 'minor', changelog: { title: 'Features', hidden: false } },
  },
};

function breakingFeature(body: string): ChangelogChange {
  return {
    type: 'feat',
    scope: '',
    description: 'move the session store',
    affectedProjects: '*',
    body,
    isBreaking: true,
    githubReferences: [],
  };
}

function render(version: string, change: ChangelogChange): Promise<string> {
  const config = {
    changes: [change],
    changelogEntryVersion: version,
    project: null,
    entryWhenNoChanges: false,
    isVersionPlans: false,
    changelogRenderOptions: { authors: false, commitReferences: false, versionTitleDate: false },
    conventionalCommitsConfig,
    remoteReleaseClient: { getRemoteRepoData: () => null },
  };
  return new ChangelogRenderer(config as unknown as RendererConfig).render();
}

describe('ChangelogRenderer', () => {
  it('gives a major version the heading level that the release notes are read from', async () => {
    const changelog = await render('3.0.0', breakingFeature('BREAKING CHANGE: sign in again.'));

    expect(changelog.split('\n')[0]).toBe('## 3.0.0');
  });

  it('keeps the explanation of a breaking change and drops the list of changed files', async () => {
    const body = [
      'BREAKING CHANGE: sign in again.',
      'Old sessions end.',
      '',
      'M\t.env.example',
      'A\tdocs/sessions.md',
      'R100\tlibs/a.ts\tlibs/b.ts',
      '',
    ].join('\n');

    const changelog = await render('3.0.0', breakingFeature(body));

    expect(changelog).toContain('sign in again.');
    expect(changelog).toContain('Old sessions end.');
    expect(changelog).not.toMatch(/\.env\.example|docs\/sessions\.md|libs\/[ab]\.ts/);
  });
});
