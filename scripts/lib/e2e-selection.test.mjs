//
// Unit tests for planE2eRun, run by `node --test` from the Scripts step. The
// cases are the rows of "Tests: two pull requests in three run every browser
// test: run those of the areas touched, plus one from each other area" (issue
// 2340).
//
// The package test files and the areas written in them are a hand-written map:
// the real read needs a compiler package this step runs without.
//

import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import { basicTestOf } from './e2e-listing.mjs';
import { nameOf, planE2eRun, REGISTRY, STACK, STACK_RULE } from './e2e-selection.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const MERGE_BASE = 'a1b2c3d';

const AREAS = ['Capture', 'Triage', 'Sign-in', 'Whiteboard', 'Panels', 'Dashboards', 'Ahead of its code'];

/** The browser tests: three under Capture, one under each other area, and a file two areas share. */
const WALKS = [
  { area: 'Capture', where: 'capture.test.ts', walk: 'Capture › a thought is kept › lists it' },
  { area: 'Capture', where: 'capture.test.ts', walk: 'Capture › a thought is kept › undoes it' },
  { area: 'Capture', where: 'capture.test.ts', walk: 'Capture › the box › grows' },
  { area: 'Triage', where: 'triage.test.ts', walk: 'Triage › dismissing › leaves the inbox' },
  { area: 'Triage', where: 'triage.test.ts', walk: 'Triage › waiting › puts a date on the row' },
  { area: 'Sign-in', where: 'sign-in.test.ts', walk: 'Sign-in › you sign in › leaves for Google' },
  { area: 'Whiteboard', where: 'whiteboard.test.ts', walk: 'Whiteboard › a board is added › draws it' },
  { area: 'Whiteboard', where: 'whiteboard-delete.test.ts', walk: 'Whiteboard › Delete › removes the selection' },
  { area: 'Panels', where: 'panels.test.ts', walk: 'Panels › a panel is added › keeps it' },
  { area: 'Panels', where: 'filing.test.ts', walk: 'Panels › an item is filed › still there after a reload' },
  { area: 'Dashboards', where: 'dashboards.test.ts', walk: 'Dashboards › one is added › opens empty' },
  // The one file two areas are written in.
  { area: 'Triage', where: 'filing.test.ts', walk: 'Triage › an item is put back › comes back out of the panel' },
];

const CONCEPTS = AREAS.map((key) => ({ key, basicBrowserTest: WALKS.find((walk) => walk.area === key) ? basicTestOf(WALKS.find((walk) => walk.area === key)) : undefined }));

/** Package test files, each with the areas its tests are written under and how many each. */
const TESTS = {
  'apps/web/tests/unit/components/ItemForm.test.tsx': { Capture: 2 },
  'apps/web/tests/unit/lib/board.test.ts': { Whiteboard: 5, Panels: 2 },
  'apps/api/tests/unit/domain/items.test.ts': { Triage: 3, Capture: 1 },
  'apps/api/tests/unit/domain/tied.test.ts': { Capture: 2, Dashboards: 2 },
  'apps/web/tests/unit/lib/format.test.ts': { Panels: 1 },
  'apps/api/tests/unit/lib/format.test.ts': { Dashboards: 1 },
  'apps/api/tests/unit/lib/index.test.ts': { 'Sign-in': 1 },
  'apps/web/tests/unit/no-area.test.ts': {},
};

const testPaths = Object.keys(TESTS);
const areasIn = (path) => new Map(Object.entries(TESTS[path]));

function plan(changedFiles, overrides = {}) {
  return planE2eRun({ event: 'pull_request', mergeBase: MERGE_BASE, changedFiles, concepts: CONCEPTS, walks: WALKS, testPaths, areasIn, ...overrides });
}

const basicsOf = (result) => result.basic.map((each) => each.area);

describe('planE2eRun', () => {
  it('requires the registry, the listing, the test files and their areas rather than guessing', () => {
    assert.throws(() => planE2eRun({ event: 'pull_request', mergeBase: MERGE_BASE, changedFiles: [] }), /needs the registry/);
  });

  describe('a pull request runs the areas it touches in full, and one basic test from each other area', () => {
    it('a package test file whose tests are mostly Whiteboard runs Whiteboard', () => {
      const result = plan(['apps/web/tests/unit/lib/board.test.ts']);
      assert.deepEqual(result.areas, ['Whiteboard']);
      assert.deepEqual(result.changedBy, { Whiteboard: 'apps/web/tests/unit/lib/board.test.ts' });
      assert.deepEqual(basicsOf(result), ['Capture', 'Dashboards', 'Panels', 'Sign-in', 'Triage']);
    });

    it('a package test file whose tests are split evenly runs every tied area', () => {
      assert.deepEqual(plan(['apps/api/tests/unit/domain/tied.test.ts']).areas, ['Capture', 'Dashboards']);
    });

    it('a source file takes the area of the test file of the same name', () => {
      const result = plan(['apps/api/src/domain/items.ts']);
      assert.deepEqual(result.areas, ['Triage']);
      assert.deepEqual(result.changedBy, { Triage: 'apps/api/src/domain/items.ts' });
    });

    it('compares names lowercased and without dashes, `.test` and the extension', () => {
      assert.deepEqual(plan(['apps/web/src/components/item-form.tsx']).areas, ['Capture']);
      assert.deepEqual(plan(['apps/web/src/components/ItemForm.tsx']).areas, ['Capture']);
      assert.equal(nameOf('apps/web/tests/unit/components/ItemForm.test.tsx'), nameOf('apps/web/src/components/item-form.ts'));
    });

    it('the same name in two packages runs both areas', () => {
      assert.deepEqual(plan(['apps/web/src/lib/format.ts']).areas, ['Dashboards', 'Panels']);
    });

    it('a source file with no test file of its name adds no area, and the plan names it', () => {
      const result = plan(['apps/api/src/orphan.ts', 'apps/web/src/components/ItemForm.tsx']);
      assert.deepEqual(result.areas, ['Capture']);
      assert.deepEqual(result.unplaced, [{ path: 'apps/api/src/orphan.ts', reason: 'no test file has its name' }]);
    });

    it('a test file of the name with no area written in it adds none', () => {
      const result = plan(['apps/web/src/no-area.ts', 'apps/web/src/components/ItemForm.tsx']);
      assert.deepEqual(result.unplaced, [{ path: 'apps/web/src/no-area.ts', reason: 'the test file of its name has no area' }]);
    });

    it('a package test file with no area written in it is named', () => {
      const result = plan(['apps/web/tests/unit/no-area.test.ts']);
      assert.deepEqual(result.areas, []);
      assert.deepEqual(result.unplaced, [{ path: 'apps/web/tests/unit/no-area.test.ts', reason: 'no area is written in this test file' }]);
    });

    it('a file whose area has no browser test adds none, and the plan names the area', () => {
      const result = plan(['apps/api/src/ahead.ts'], { testPaths: ['apps/api/tests/unit/ahead.test.ts'], areasIn: () => new Map([['Ahead of its code', 2]]) });
      assert.deepEqual(result.areas, []);
      assert.deepEqual(result.unplaced, [{ path: 'apps/api/src/ahead.ts', reason: 'no browser test is written under Ahead of its code' }]);
    });

    it('a browser test file runs the areas written in it', () => {
      const result = plan(['tests/e2e/filing.test.ts']);
      assert.deepEqual(result.areas, ['Panels', 'Triage']);
      assert.deepEqual(result.changedBy, { Panels: 'tests/e2e/filing.test.ts', Triage: 'tests/e2e/filing.test.ts' });
    });

    it('a browser test file the listing no longer holds adds no area, and the plan names it', () => {
      const result = plan(['tests/e2e/deleted.test.ts', 'tests/e2e/capture.test.ts']);
      assert.deepEqual(result.areas, ['Capture']);
      assert.deepEqual(result.unplaced, [{ path: 'tests/e2e/deleted.test.ts', reason: 'the listing holds no test of this file' }]);
    });

    it('shared support code adds no area and is named', () => {
      const result = plan(['tests/e2e/support/app.ts', 'tests/e2e/capture.test.ts']);
      assert.deepEqual(result.areas, ['Capture']);
      assert.equal(result.unplaced[0].path, 'tests/e2e/support/app.ts');
    });

    it('a browser test with no area is a full run naming the file', () => {
      const walks = [...WALKS, { area: null, where: 'loose.test.ts', walk: 'a loose test' }];
      const result = plan(['tests/e2e/loose.test.ts'], { walks });
      assert.deepEqual(result.forced, { rule: 'spec with no area', path: 'tests/e2e/loose.test.ts' });
    });

    it('a file that is not a test file or a source file adds no area and is named', () => {
      const result = plan(['docs/architecture.yml', 'scripts/cycle-time.mjs', 'apps/web/tests/unit/x.json']);
      assert.deepEqual(result.areas, []);
      assert.deepEqual(result.unplaced.map((each) => each.path), ['docs/architecture.yml', 'scripts/cycle-time.mjs', 'apps/web/tests/unit/x.json']);
    });

    it('ignores a documentation-only path beside a product change', () => {
      const result = plan(['docs/functional-definition.md', 'tests/e2e/capture.test.ts']);
      assert.deepEqual(result.areas, ['Capture']);
      assert.deepEqual(result.unplaced, []);
    });

    it('carries the basic test of every area that has browser tests and is not run in full, never an empty round', () => {
      const result = plan(['apps/api/src/orphan.ts']);
      assert.deepEqual(result.areas, []);
      assert.deepEqual(basicsOf(result), ['Capture', 'Dashboards', 'Panels', 'Sign-in', 'Triage', 'Whiteboard']);
      assert.equal(result.basic.find((each) => each.area === 'Capture').test, 'capture.test.ts › Capture › a thought is kept › lists it');
    });

    it('carries no basic test for an area that is run in full, or one with no browser test', () => {
      const result = plan(['tests/e2e/triage.test.ts']);
      assert.ok(!basicsOf(result).includes('Triage'));
      assert.ok(!basicsOf(result).includes('Ahead of its code'));
    });

    it('runs an area in full when its basic test is not in the listing, the safe side', () => {
      const concepts = CONCEPTS.map((concept) => (concept.key === 'Sign-in' ? { ...concept, basicBrowserTest: 'sign-in.test.ts › Sign-in › renamed' } : concept));
      const missing = CONCEPTS.map((concept) => (concept.key === 'Dashboards' ? { key: 'Dashboards' } : concept));
      assert.deepEqual(plan(['tests/e2e/capture.test.ts'], { concepts }).areas, ['Capture', 'Sign-in']);
      assert.deepEqual(plan(['tests/e2e/capture.test.ts'], { concepts: missing }).areas, ['Capture', 'Dashboards']);
    });
  });

  describe('the area registry', () => {
    const changed = [REGISTRY];

    it('a limit, a label, a comment or a basic test changed selects nothing', () => {
      const result = plan(changed, { previousAreas: AREAS });
      assert.deepEqual(result.areas, []);
      assert.deepEqual(result.unplaced, []);
    });

    it('an area added runs that area', () => {
      const result = plan(changed, { previousAreas: AREAS.filter((key) => key !== 'Triage') });
      assert.deepEqual(result.areas, ['Triage']);
      assert.deepEqual(result.changedBy, { Triage: REGISTRY });
    });

    it('an area renamed runs the new name, which the old registry did not hold', () => {
      const result = plan(changed, { previousAreas: AREAS.map((key) => (key === 'Panels' ? 'Panel' : key)) });
      assert.deepEqual(result.areas, ['Panels']);
    });

    it('an area added that has no browser test runs nothing', () => {
      assert.deepEqual(plan(changed, { previousAreas: AREAS.filter((key) => key !== 'Ahead of its code') }).areas, []);
    });

    it('a registry the merge-base cannot give is a full run', () => {
      assert.deepEqual(plan(changed, { previousAreas: null }).forced, { rule: 'registry unreadable', path: REGISTRY });
    });
  });

  describe('what forces every test', () => {
    const forcing = [
      ['.github/workflows/ci.yml', 'workflow or action'],
      ['.github/actions/setup/action.yml', 'workflow or action'],
      ['pnpm-lock.yaml', 'lockfile'],
      ['package.json', 'any package.json'],
      ['apps/web/package.json', 'any package.json'],
      ['tsconfig.base.json', 'any tsconfig'],
      ['apps/api/tsconfig.json', 'any tsconfig'],
      ['playwright.config.ts', STACK_RULE],
      ['scripts/ci-e2e.mjs', STACK_RULE],
      ['scripts/e2e-stack.mjs', STACK_RULE],
      ['scripts/lib/stack.mjs', STACK_RULE],
      ['apps/harness-monitor/tests/e2e-worker.ts', STACK_RULE],
      ['apps/api/migrations/0017_new.sql', STACK_RULE],
      ['apps/harness-monitor/migrations/0011_new.sql', STACK_RULE],
      ['apps/api/seed.sql', STACK_RULE],
      ['apps/web/vite.config.ts', STACK_RULE],
      ['apps/web/public/share-target-sw.js', STACK_RULE],
      ['apps/web/src/appearanceBoot.js', STACK_RULE],
    ];
    for (const [path, rule] of forcing) {
      it(`${path} beside a file with an owner, naming the rule and the path`, () => {
        const result = plan(['tests/e2e/capture.test.ts', path]);
        assert.equal(result.mode, 'full');
        assert.deepEqual(result.forced, { rule, path });
      });
    }

    it('another workflow is no part of the job, so it adds no area and forces nothing', () => {
      const result = plan(['.github/workflows/deploy-production.yml', 'tests/e2e/capture.test.ts']);
      assert.deepEqual(result.areas, ['Capture']);
      assert.deepEqual(result.unplaced, [{ path: '.github/workflows/deploy-production.yml', reason: 'not a test file or a source file' }]);
    });

    it('the web entry is an ordinary source file, so it forces nothing', () => {
      const result = plan(['apps/web/src/main.tsx']);
      assert.equal(result.mode, 'selected');
      assert.deepEqual(result.unplaced, [{ path: 'apps/web/src/main.tsx', reason: 'no test file has its name' }]);
    });

    it('a push to main, whatever the merged diff was', () => {
      assert.deepEqual(plan(['tests/e2e/capture.test.ts'], { event: 'push' }).forced, { rule: 'push to main', path: null });
    });

    it('an event that is neither', () => {
      assert.deepEqual(plan(['tests/e2e/capture.test.ts'], { event: 'schedule' }).forced, { rule: 'not a pull request', path: null });
    });

    it('a merge-base that could not be placed, so the changed files cannot be read', () => {
      assert.deepEqual(plan(['tests/e2e/capture.test.ts'], { mergeBase: null }).forced, { rule: 'diff unreadable', path: null });
    });

    it('an empty diff, or one with no product file in it', () => {
      assert.deepEqual(plan([]).forced, { rule: 'no product file in the diff', path: null });
      assert.deepEqual(plan(['docs/architecture.md']).forced, { rule: 'no product file in the diff', path: null });
    });
  });

  describe('the stack', () => {
    for (const entry of STACK) {
      it(`${entry} exists`, () => {
        const path = `${root}${entry}`;
        assert.ok(existsSync(path), `${entry} is part of the stack and no longer exists: rename it in scripts/lib/e2e-selection.mjs too`);
        assert.equal(statSync(path).isDirectory(), entry.endsWith('/'), `${entry} is ${entry.endsWith('/') ? 'a folder in the list and a file on disk' : 'a file in the list and a folder on disk'}`);
      });
    }

    /** The files inside scripts/ that `file` imports, repo-relative. */
    const importsWithinScripts = (file) =>
      [...readFileSync(`${root}${file}`, 'utf8').matchAll(/^(?:import\s[^;]*?\sfrom|import|\}\s*from)\s+'(\.[^']+)'/gm)]
        .map((match) => posix.join(dirname(file), match[1]))
        .filter((path) => path.startsWith('scripts/') && existsSync(`${root}${path}`));

    it('lists every script scripts/e2e-stack.mjs and playwright.config.ts import, and those import in turn', () => {
      const seen = new Set();
      const walk = (file) => {
        for (const path of importsWithinScripts(file)) {
          if (seen.has(path)) continue;
          seen.add(path);
          walk(path);
        }
      };
      walk('scripts/e2e-stack.mjs');
      walk('playwright.config.ts');
      assert.ok(seen.size >= 4, 'the import lines were not read');
      const missing = [...seen].filter((path) => !STACK.includes(path));
      assert.deepEqual(missing, [], `imported by the stack and not listed in STACK in scripts/lib/e2e-selection.mjs`);
    });

    it('lists the scripts the job’s own step runs', () => {
      for (const path of ['scripts/ci-e2e.mjs', 'scripts/lib/e2e-selection.mjs', 'scripts/lib/e2e-shards.mjs']) assert.ok(STACK.includes(path), path);
    });
  });

  describe('the rule that forced every test', () => {
    it('names a spec with no place by the file, and a stack file by the rule and the path', () => {
      assert.deepEqual(plan(['playwright.config.ts']).forced, { rule: STACK_RULE, path: 'playwright.config.ts' });
    });
  });
});

describe('the repository’s own registry', () => {
  const { concepts } = JSON.parse(readFileSync(`${root}${REGISTRY}`, 'utf8'));
  const withTests = concepts.filter((concept) => typeof concept.basicBrowserTest === 'string');

  it('has areas with browser tests', () => {
    assert.ok(withTests.length >= 20);
  });

  for (const concept of withTests) {
    it(`${concept.key} names a basic browser test written in a test file under its own describe`, () => {
      const [file, area, ...titles] = String(concept.basicBrowserTest).split(' › ');
      assert.ok(titles.length >= 1, `${concept.key} names no basicBrowserTest in ${REGISTRY}`);
      assert.equal(area, concept.key);
      const path = `${root}tests/e2e/${file}`;
      assert.ok(existsSync(path), `${file} does not exist`);
      assert.ok(readFileSync(path, 'utf8').includes(titles.at(-1).slice(0, 40)), `${titles.at(-1)} is not written in ${file}`);
    });
  }

  it('a pull request that adds one test and changes a label runs fewer tests than there are', () => {
    // Every area holds its basic test and two more, each area's two in a file of its own; the pull request changes the first area's file, as adding a test does, and the registry, as changing a label does.
    const extra = (concept) => `${concept.key.replace(/\W+/g, '-').toLowerCase()}-more.test.ts`;
    const walks = withTests.flatMap((concept) => {
      const [where, area, ...titles] = concept.basicBrowserTest.split(' › ');
      return [
        { area, where, walk: [area, ...titles].join(' › ') },
        { area, where: extra(concept), walk: `${area} › one › two` },
        { area, where: extra(concept), walk: `${area} › one › three` },
      ];
    });
    const result = planE2eRun({
      event: 'pull_request',
      mergeBase: MERGE_BASE,
      changedFiles: [`tests/e2e/${extra(withTests[0])}`, REGISTRY],
      concepts,
      walks,
      testPaths: [],
      areasIn: () => new Map(),
      previousAreas: concepts.map((concept) => concept.key),
    });
    const run = walks.filter((walk) => result.areas.includes(walk.area)).length + result.basic.length;
    assert.deepEqual(result.areas, [withTests[0].key]);
    assert.equal(result.basic.length, withTests.length - 1);
    assert.ok(run < walks.length, `${run} of ${walks.length}`);
  });
});
