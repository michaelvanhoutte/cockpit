import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DOCUMENT_LIMITS, testsToRun, WRITING_RULES } from './local-tests.mjs';

const PACKAGES = [
  { name: '@cockpit/api', dir: 'apps/api' },
  { name: '@cockpit/web', dir: 'apps/web' },
  { name: '@cockpit/shared', dir: 'packages/shared' },
];

const FILES = [
  'apps/api/src/domain/sort.ts',
  'apps/api/src/domain/lonely.ts',
  'apps/api/src/domain/versioned.ts',
  'apps/api/src/domain/types.d.ts',
  'apps/api/src/domain/rules.json',
  'apps/api/src/index.ts',
  'apps/api/tests/unit/domain/sort.test.ts',
  'apps/api/tests/unit/domain/versioned.v3.test.ts',
  'apps/api/tests/unit/domain/versioned-other.test.ts',
  'apps/api/tests/integration/http/sort.test.ts',
  'apps/api/tests/contract/clean-up-a-note.v25.test.ts',
  'apps/api/tests/contract/lonely.test.ts',
  'apps/web/src/Panel.tsx',
  'apps/web/tests/unit/components/Panel.test.tsx',
  'apps/web/src/ItemForm.tsx',
  'apps/web/tests/unit/item-form.test.ts',
  'apps/web/tests/unit/sort.test.ts',
  'packages/shared/src/sort.ts',
  'packages/shared/tests/unit/sort.test.ts',
  'packages/connector-sdk/src/index.ts',
  'poc/idea/main.ts',
  'eslint.config.mjs',
  'tools/selection/README.md',
  'scripts/lib/thing.mjs',
  'scripts/lib/thing.test.mjs',
  'scripts/lib/bare.mjs',
  'scripts/local-changes.mjs',
  'tests/lint/rule.test.mjs',
  'tests/e2e/panels.test.ts',
  'tests/e2e/support/fixtures.ts',
  'tests/e2e/lonely.ts',
  'apps/android-widget/app/src/Widget.kt',
  'apps/android-widget/app/src/WidgetTest.kt',
  'docs/architecture.md',
];

/** What it prints for `paths`, with the workspace and the files above. */
const run = (paths, { files = FILES, packages = PACKAGES } = {}) => testsToRun({ paths, files: () => files, packages: () => packages });

describe('what to run for what changed', () => {
  it('prints the test files of a source file with some, in its own package', () => {
    assert.deepEqual(run(['apps/api/src/domain/sort.ts']), ['pnpm --filter @cockpit/api test tests/integration/http/sort.test.ts tests/unit/domain/sort.test.ts']);
  });

  it('prints a changed test file as its own command, with no other test matched to it', () => {
    assert.deepEqual(run(['apps/web/tests/unit/components/Panel.test.tsx']), ['pnpm --filter @cockpit/web test tests/unit/components/Panel.test.tsx']);
  });

  it('prints the file, and that no test has its name, for a source file with none', () => {
    const [line, ...rest] = run(['apps/api/src/domain/lonely.ts']);
    assert.deepEqual(rest, []);
    assert.match(line, /^apps\/api\/src\/domain\/lonely\.ts: no test file has its name\. .*write the missing test/);
  });

  it('prints only the writing rules, and never asks for the workspace, for documentation only', () => {
    const asked = [];
    const lines = testsToRun({ paths: ['docs/architecture.md', 'CLAUDE.md'], files: () => asked.push('files') && [], packages: () => asked.push('packages') && [] });
    assert.deepEqual(lines, [`pnpm test:node ${DOCUMENT_LIMITS} ${WRITING_RULES}`]);
    assert.deepEqual(asked, []);
  });
});

describe('which test files belong to a source file', () => {
  it('matches a name followed by a dot or written in dashes, and not one that merely begins with the same letters', () => {
    assert.deepEqual(run(['apps/web/src/ItemForm.tsx']), ['pnpm --filter @cockpit/web test tests/unit/item-form.test.ts']);
    assert.deepEqual(run(['apps/api/src/domain/versioned.ts']), ['pnpm --filter @cockpit/api test tests/unit/domain/versioned.v3.test.ts']);
  });

  it('stays in its own package: web and shared tests named sort are not run for the API', () => {
    assert.deepEqual(run(['packages/shared/src/sort.ts']), ['pnpm --filter @cockpit/shared test tests/unit/sort.test.ts']);
  });

  it('never matches a source file to a contract or browser test', () => {
    assert.match(run(['apps/api/src/domain/lonely.ts'])[0], /no test file has its name/);
    assert.match(run(['tests/e2e/lonely.ts'])[0], /browser test support/);
  });

  it('joins and deduplicates the files of one package into one command, in a fixed order', () => {
    const lines = run(['apps/web/src/Panel.tsx', 'apps/web/tests/unit/components/Panel.test.tsx', 'apps/web/tests/unit/sort.test.ts']);
    assert.deepEqual(lines, ['pnpm --filter @cockpit/web test tests/unit/components/Panel.test.tsx tests/unit/sort.test.ts']);
  });

  it('gives one command per package', () => {
    const lines = run(['apps/web/src/Panel.tsx', 'packages/shared/src/sort.ts']);
    assert.deepEqual(lines, ['pnpm --filter @cockpit/web test tests/unit/components/Panel.test.tsx', 'pnpm --filter @cockpit/shared test tests/unit/sort.test.ts']);
  });

  it('runs the root group, scripts and the lint and runner tests, through test:node', () => {
    assert.deepEqual(run(['scripts/lib/thing.mjs', 'tests/lint/rule.test.mjs']), ['pnpm test:node scripts/lib/thing.test.mjs tests/lint/rule.test.mjs']);
    assert.deepEqual(run(['scripts/local-changes.mjs']).length, 1);
    assert.match(run(['scripts/lib/bare.mjs'])[0], /^scripts\/lib\/bare\.mjs: no test file has its name/);
  });

  it('names a source file of a package with no tests of its own', () => {
    assert.deepEqual(run(['packages/connector-sdk/src/index.ts']).length, 1);
    assert.match(run(['packages/connector-sdk/src/index.ts'])[0], /^packages\/connector-sdk\/src\/index\.ts: no test file has its name/);
  });
});

describe('what is not run by name', () => {
  it('prints a changed browser test as a browser command and a changed contract suite as its package command, by prompt name', () => {
    assert.deepEqual(run(['tests/e2e/panels.test.ts']), ['pnpm test:e2e tests/e2e/panels.test.ts']);
    assert.deepEqual(run(['apps/api/tests/contract/clean-up-a-note.v25.test.ts', 'apps/api/tests/contract/lonely.test.ts']), ['pnpm --filter @cockpit/api test:contract clean-up-a-note lonely']);
  });

  it('prints nothing for styles, data, declarations, root configs and a POC, and for a file that was deleted', () => {
    assert.deepEqual(run(['apps/api/src/domain/rules.json', 'apps/api/src/domain/types.d.ts', 'apps/web/src/a.css', 'apps/api/migrations/0001.sql', 'apps/api/src/domain/gone.ts', 'poc/idea/main.ts', 'eslint.config.mjs']), []);
  });

  it('points at the Gradle command for the Android widget, once', () => {
    const lines = run(['apps/android-widget/app/src/Widget.kt', 'apps/android-widget/app/src/WidgetTest.kt']);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^apps\/android-widget: .*android-widget\.md/);
  });
});

describe('what a command names', () => {
  it('quotes a path holding anything unusual and flattens a control character', () => {
    const files = ['apps/web/tests/unit/odd name.test.ts', 'apps/web/src/odd name.ts'];
    assert.deepEqual(run(['apps/web/src/odd name.ts'], { files }), ["pnpm --filter @cockpit/web test 'tests/unit/odd name.test.ts'"]);
    const [line] = run(['apps/web/src/a\nb.ts'], { files: ['apps/web/src/a\nb.ts'] });
    assert.doesNotMatch(line, /\n/);
  });

  it('adds the writing rules, in the same test:node command, when Markdown changed beside code', () => {
    for (const markdown of ['docs/architecture.md', 'tools/selection/README.md']) {
      assert.deepEqual(run(['scripts/lib/thing.mjs', markdown]), [`pnpm test:node ${DOCUMENT_LIMITS} scripts/lib/thing.test.mjs ${WRITING_RULES}`], markdown);
    }
  });
});
