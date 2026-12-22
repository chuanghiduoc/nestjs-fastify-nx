import { createRequire } from 'node:module';

const { default: DefaultChangelogRenderer } = createRequire(import.meta.url)(
  'nx/release/changelog-renderer',
);

const GIT_NAME_STATUS_LINE = /^(?:[ADMTUXB]|[CR]\d+)\t.*$/gm;
const MAJOR_VERSION_HEADING = /^# /;

export default class ChangelogRenderer extends DefaultChangelogRenderer {
  renderVersionTitle() {
    return super.renderVersionTitle().replace(MAJOR_VERSION_HEADING, '## ');
  }

  extractBreakingChangeExplanation(message) {
    return super.extractBreakingChangeExplanation(message?.replace(GIT_NAME_STATUS_LINE, ''));
  }
}
