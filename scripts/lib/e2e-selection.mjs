//
// What the `E2E (F3)` job in .github/workflows/ci.yml runs on a pull request:
// every test (`full`), or the browser tests of the areas the change touches
// plus one basic test from every other area (`selected`): "Tests: two pull
// requests in three run every browser test: run those of the areas touched,
// plus one from each other area" (issue 2340). `main` still runs everything
// after the merge.
//
// An area is the outer `describe` of a browser test, and the registry
// (tools/test-explorer/concepts.json) lists the areas. A changed file touches:
//
// - a browser test file: the areas written in it. A test under no area is a
//   full run, and a file the listing no longer holds adds none;
// - a package test file: the area most of its tests are written under, every
//   tied area on a tie;
// - a source file (`/src/`, `.ts` or `.tsx`): the area of the package test
//   file of the same name, in every package. Names are compared lowercased,
//   without `.test`, the extension or dashes, so `ItemForm.tsx` is
//   `item-form.test.ts`;
// - the registry: an area key it did not hold at the merge-base. A limit, a
//   label or a basic test changed selects nothing;
// - anything else: no area, and the plan names the file with its reason in
//   `unplaced`. The basic tests and `main` cover it.
//
// `full` is forced by the job's own workflow and the actions it uses, the
// lockfile, a package.json, a tsconfig, and `STACK`. Another workflow, such as
// a deploy, is never part of this job and adds no area.
//
// Pure: no git, no filesystem, no process, and no compiler package, so it runs
// on a bare checkout. scripts/ci-e2e.mjs reads all of that; the test files'
// areas come in as `areasIn`.
//

import { basename } from 'node:path';

import { isNonProduct } from './what-changed.mjs';
import { isTsconfig, SPECS } from './test-selection.mjs';

const SUPPORT = 'tests/e2e/support/';
const LOCKFILE = 'pnpm-lock.yaml';
/** The workflow the job is in, and the actions it uses. */
const WORKFLOWS = ['.github/workflows/ci.yml', '.github/actions/'];

/** The registry of areas, which names each area's basic browser test. */
export const REGISTRY = 'tools/test-explorer/concepts.json';

/** The rule that forces every test for a change to `STACK`. */
export const STACK_RULE = "the browser tests' stack";

/**
 * What the browser tests start from or the job runs with, so a change to any of
 * it is a full run naming it. A name ending in `/` is a folder and stands for
 * every file under it. scripts/lib/e2e-selection.test.mjs asserts that each
 * exists and that every script `scripts/e2e-stack.mjs` and `playwright.config.ts`
 * import is listed, so a new import cannot be left out.
 */
export const STACK = [
  'playwright.config.ts',
  // The job's own step: what it runs and how it deals the tests.
  'scripts/ci-e2e.mjs',
  'scripts/lib/e2e-selection.mjs',
  'scripts/lib/e2e-shards.mjs',
  'scripts/lib/e2e-listing.mjs', // the listing the step reads
  'scripts/lib/merge-base.mjs', // the diff the step reads
  // The stack and what it imports.
  'scripts/e2e-stack.mjs',
  'scripts/lib/processes.mjs',
  'scripts/lib/ports.mjs',
  'scripts/lib/stub-issuer.mjs',
  'scripts/lib/stub-gmail-search.mjs',
  'scripts/lib/stub-newsletters.mjs',
  'scripts/lib/stub-graph.mjs',
  'scripts/lib/stack.mjs',
  // The reporters the config and the step name by path.
  'scripts/lib/playwright-session-reporter.mjs',
  'scripts/lib/playwright-set-aside-reporter.mjs',
  'scripts/lib/playwright-set-aside.mjs',
  // The Worker entry the stack hands Wrangler.
  'apps/harness-monitor/tests/e2e-worker.ts',
  // What the stack starts from that no import names.
  'apps/api/migrations/',
  'apps/harness-monitor/migrations/',
  'apps/api/seed.sql',
  'apps/api/wrangler.jsonc',
  'apps/harness-monitor/wrangler.jsonc',
  'apps/web/vite.config.ts',
  'apps/web/index.html',
  'apps/web/public/', // served as it is: the service worker's imported script, the icon, the privacy page
  // Inlined into the page by vite.config.ts through `new URL(...)`, which is no import.
  'apps/web/src/appearanceBoot.js',
  'apps/web/src/visitCount.js',
];

const within = (path, list) => list.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));

/** The rule that makes `path`, changed, a full run, or null where it forces nothing. */
function ruleForcingFull(path) {
  if (within(path, WORKFLOWS)) return 'workflow or action';
  if (path === LOCKFILE) return 'lockfile';
  if (basename(path) === 'package.json') return 'any package.json';
  if (isTsconfig(path)) return 'any tsconfig';
  if (within(path, STACK)) return STACK_RULE;
  return null;
}

/** A `full` plan, its `reason` the sentence the job prints and `forced` the `{ rule, path }` the record keeps (scripts/lib/e2e-record.mjs); `path` is null where an event or an unreadable diff is to blame, not a file. */
function full(rule, path, reason) {
  return { mode: 'full', reason, forced: { rule, path } };
}

/** A source file's name as it is compared with a test file's: lowercased, without the extension, `.test` or dashes. */
export function nameOf(path) {
  return basename(path)
    .toLowerCase()
    .replace(/\.(?:ts|tsx)$/, '')
    .replace(/\.test$/, '')
    .replaceAll('-', '');
}

const isSource = (path) => path.includes('/src/') && /\.(?:ts|tsx)$/.test(path);

/** The area or areas most of a test file's tests are written under: every tied one. `counts` maps area to tests. */
function mainAreas(counts) {
  const most = Math.max(0, ...counts.values());
  return most === 0 ? [] : [...counts].filter(([, count]) => count === most).map(([area]) => area);
}

/**
 * @param {object} input
 * @param {string} input.event `GITHUB_EVENT_NAME`
 * @param {string | null} input.mergeBase
 * @param {string[]} input.changedFiles repo-relative, as `git diff --name-only` prints them
 * @param {{ key: string, basicBrowserTest?: string }[]} input.concepts the registry
 * @param {{ area: string | null, where: string, walk: string }[]} input.walks the tier's listing (`walksIn`); `where` is relative to tests/e2e
 * @param {string[]} input.testPaths every package test file (not the browser tests)
 * @param {(path: string) => Map<string, number>} input.areasIn the areas a package test file's tests are written under, with how many each; read only for the files a change reaches
 * @param {string[] | null | undefined} [input.previousAreas] the registry's area keys at the merge-base, read only where the registry changed; null where that could not be read
 * @returns {{ mode: 'full', reason: string, forced: { rule: string, path: string | null } } | { mode: 'selected', areas: string[], basic: { area: string, test: string }[], changedBy: Record<string, string>, unplaced: { path: string, reason: string }[] }}
 *   `areas` run in full and `basic` is one test from each other area that has browser tests;
 *   `changedBy` names, per area run in full, the first changed file that selected it;
 *   `unplaced` lists the changed files that selected no area, with why
 */
export function planE2eRun({ event, mergeBase, changedFiles = [], concepts, walks, testPaths, areasIn, previousAreas }) {
  if (!concepts || !walks || !testPaths || !areasIn) throw new Error('planE2eRun needs the registry, the tier’s listing, the package test files and their areas.');
  if (event !== 'pull_request') return event === 'push' ? full('push to main', null, 'push to main') : full('not a pull request', null, 'not a pull request');
  if (!mergeBase) return full('diff unreadable', null, 'no merge-base to diff against');

  const productFiles = changedFiles.filter((path) => !isNonProduct(path));
  if (productFiles.length === 0) return full('no product file in the diff', null, 'no product file in the diff');

  for (const path of productFiles) {
    const rule = ruleForcingFull(path);
    if (rule) return full(rule, path, `${path} (${rule})`);
  }

  const withWalks = new Set(walks.filter((walk) => walk.area !== null).map((walk) => walk.area));
  const changedBy = new Map();
  const unplaced = [];
  /** Selects the areas a changed file touches, or names the file where none of them has a browser test. */
  const take = (areas, path) => {
    const tested = areas.filter((area) => withWalks.has(area));
    for (const area of tested) if (!changedBy.has(area)) changedBy.set(area, path);
    if (areas.length > 0 && tested.length === 0) unplaced.push({ path, reason: `no browser test is written under ${[...new Set(areas)].join(' or ')}` });
  };
  const testSet = new Set(testPaths);
  let byName = null;

  for (const path of productFiles) {
    if (path === REGISTRY) {
      if (!previousAreas) return full('registry unreadable', path, `${path} at the merge-base could not be read, so no new area can be told`);
      take(concepts.map(({ key }) => key).filter((key) => !previousAreas.includes(key)), path);
      continue;
    }

    if (path.startsWith(SPECS)) {
      if (path.startsWith(SUPPORT)) {
        unplaced.push({ path, reason: 'shared support code adds no area; the test files changed with it do' });
        continue;
      }
      const own = walks.filter((walk) => `${SPECS}${walk.where}` === path);
      if (own.some((walk) => walk.area === null)) return full('spec with no area', path, `${path} has a test under no area`);
      if (own.length === 0) {
        unplaced.push({ path, reason: path.endsWith('.test.ts') ? 'the listing holds no test of this file' : 'not a test file or a source file' });
        continue;
      }
      take(own.map((walk) => walk.area), path);
      continue;
    }

    if (testSet.has(path)) {
      const areas = mainAreas(areasIn(path));
      if (areas.length === 0) unplaced.push({ path, reason: 'no area is written in this test file' });
      take(areas, path);
      continue;
    }

    if (!isSource(path)) {
      unplaced.push({ path, reason: /\.test\.tsx?$/.test(path) ? 'no package holds this test file' : 'not a test file or a source file' });
      continue;
    }

    if (!byName) {
      byName = new Map();
      for (const test of testPaths) byName.set(nameOf(test), [...(byName.get(nameOf(test)) ?? []), test]);
    }
    const tests = byName.get(nameOf(path)) ?? [];
    const areas = tests.flatMap((test) => mainAreas(areasIn(test)));
    if (areas.length === 0) unplaced.push({ path, reason: tests.length === 0 ? 'no test file has its name' : 'the test file of its name has no area' });
    take(areas, path);
  }

  const selected = new Set(changedBy.keys());

  // An area whose basic test is not in the listing cannot be run as one, so it runs in full: the safe side.
  const basic = [];
  for (const area of [...withWalks].sort()) {
    if (selected.has(area)) continue;
    const test = concepts.find((concept) => concept.key === area)?.basicBrowserTest;
    if (test && walks.some((walk) => walk.area === area && `${walk.where} › ${walk.walk}` === test)) basic.push({ area, test });
    else {
      selected.add(area);
      changedBy.set(area, null);
    }
  }

  const areas = [...selected].sort();
  return { mode: 'selected', areas, basic, changedBy: Object.fromEntries(areas.map((area) => [area, changedBy.get(area)])), unplaced };
}
