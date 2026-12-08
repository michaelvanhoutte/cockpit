//
// Unit tests for how the Test job's work is dealt across its runners
// (scripts/lib/test-shards.mjs) and for the workflow that runs them
// (.github/workflows/ci.yml), the rows of issue 2228.
//

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { planTestRun } from './test-selection.mjs';
import { API_PACKAGE, API_SHARDS, TEST_RUNNERS, dealPlan, parseRunner, runnersOf, shardArgs } from './test-shards.mjs';

const PACKAGES = [
  { name: '@cockpit/shared', dir: 'packages/shared' },
  { name: API_PACKAGE, dir: 'apps/api' },
  { name: '@cockpit/web', dir: 'apps/web' },
  { name: '@cockpit/stability', dir: 'tools/ci-stability' },
];

const push = planTestRun({ event: 'push', mergeBase: null, changedFiles: [], packages: PACKAGES });
const pullRequest = (changedFiles, packages = PACKAGES) => planTestRun({ event: 'pull_request', mergeBase: 'abc1234', changedFiles, packages });
const runners = Array.from({ length: TEST_RUNNERS }, (_, at) => at + 1);
const namesFor = (plan, runner) => dealPlan(plan, runner).packages.map((pkg) => pkg.name);

describe('Every test a run selects runs on exactly one runner', () => {
  it('a full run: the API goes to runners 1 to 3 in parts and every other package whole to the last, and together they are the single job\'s plan', () => {
    const dealt = runners.flatMap((runner) => dealPlan(push, runner).packages.map((pkg) => ({ runner, pkg })));
    const parts = dealt.filter(({ pkg }) => pkg.name === API_PACKAGE);
    assert.deepEqual(parts.map(({ runner, pkg }) => [runner, pkg.shard]), [1, 2, 3].map((index) => [index, { index, count: API_SHARDS }]));
    const others = dealt.filter(({ pkg }) => pkg.name !== API_PACKAGE);
    assert.ok(others.every(({ runner }) => runner === TEST_RUNNERS));
    assert.ok(others.every(({ pkg }) => pkg.shard === undefined));
    assert.deepEqual([...new Set(dealt.map(({ pkg }) => pkg.name))].sort(), PACKAGES.map((pkg) => pkg.name).sort());
  });

  it('a pull request\'s changed-only run: the same shares over the selection, each package keeping its mode and reason', () => {
    const plan = pullRequest(['packages/shared/src/a.ts']);
    assert.equal(plan.packages.every((pkg) => pkg.mode === 'changed'), true);
    for (const runner of runners) {
      for (const pkg of dealPlan(plan, runner).packages) {
        const own = plan.packages.find((one) => one.name === pkg.name);
        assert.equal(pkg.mode, own.mode);
        assert.deepEqual(pkg.reason, own.reason);
        assert.equal(pkg.script, own.script);
      }
    }
    assert.deepEqual(namesFor(plan, 1), [API_PACKAGE]);
  });

  it('a package added to the workspace runs on the last runner, never on none', () => {
    const plan = pullRequest(['pnpm-lock.yaml'], [...PACKAGES, { name: '@cockpit/brand-new', dir: 'packages/brand-new' }]);
    assert.deepEqual(runners.filter((runner) => namesFor(plan, runner).includes('@cockpit/brand-new')), [TEST_RUNNERS]);
    assert.deepEqual(runnersOf('@cockpit/brand-new'), [TEST_RUNNERS]);
  });

  it('a runner dealt nothing has an empty plan, which passes', () => {
    const withoutApi = planTestRun({ event: 'push', mergeBase: null, changedFiles: [], packages: PACKAGES.filter((pkg) => pkg.name !== API_PACKAGE) });
    for (const runner of [1, 2, 3]) assert.deepEqual(dealPlan(withoutApi, runner).packages, []);
  });

  it('no runner named, as in a local run: the whole plan, as before', () => {
    assert.equal(dealPlan(push, parseRunner(undefined)), push);
    assert.equal(parseRunner(''), null);
  });

  it('a runner outside 1 to the last, or malformed, is refused naming it', () => {
    for (const value of ['0', String(TEST_RUNNERS + 1), 'two', '1/4', '-1', '2.5', ' 2']) {
      assert.throws(() => parseRunner(value), (error) => error.message.includes(`"${value}"`), value);
    }
    assert.deepEqual(['1', '2', '3', '4'].map(parseRunner), [1, 2, 3, 4]);
  });

  it('hands Vitest its own part of the API\'s suite and nothing to any package that runs whole', () => {
    assert.deepEqual(shardArgs(dealPlan(push, 2).packages[0]), [`--shard=2/${API_SHARDS}`]);
    assert.deepEqual(shardArgs(dealPlan(push, TEST_RUNNERS).packages[0]), []);
  });
});

describe('The workflow and the scripts agree on the split', () => {
  const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
  const workflow = read('../../.github/workflows/ci.yml');
  /** One job's own lines, from its key down to the next job. */
  const job = (id) => {
    const lines = workflow.split('\n');
    const start = lines.findIndex((line) => line.trimEnd() === `  ${id}:`);
    assert.notEqual(start, -1, `ci.yml has no ${id} job`);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => /^ {2}\S/.test(line) && !/^ {2}#/.test(line));
    return rest.slice(0, end === -1 ? rest.length : end).join('\n');
  };

  it('lists as many runners as the dealing knows, so a runner added in one place is not missed in the other', () => {
    const listed = /^ {8}shard: \[([\d, ]+)\]$/m.exec(job('test-runner'))?.[1].split(',').map(Number);
    assert.deepEqual(listed, runners);
    assert.match(job('test-runner'), /^ {10}TEST_RUNNER: \$\{\{ matrix\.shard \}\}$/m);
  });

  it('names the runners for the family and the fan-in for the family alone, which is what the reports and branch protection read', () => {
    assert.match(job('test-runner'), /^ {4}name: Test$/m);
    assert.match(job('test'), /^ {4}name: Test$/m);
    const protection = JSON.parse(read('../../.github/branch-protection.json')).required_status_checks.contexts;
    assert.ok(protection.includes('Test'));
    assert.deepEqual(protection.filter((name) => /^Test \(/.test(name)), []);
  });

  it('lets one red runner finish the others, and the fan-in run whatever they did short of a cancelled run', () => {
    assert.match(job('test-runner'), /^ {6}fail-fast: false$/m);
    assert.match(job('test'), /^ {4}needs: test-runner$/m);
    assert.match(job('test'), /^ {4}if: \$\{\{ !cancelled\(\) \}\}$/m);
  });

  it('kills a hung runner at 15 minutes', () => {
    assert.match(job('test-runner'), /run: node scripts\/ci-test\.mjs\n(?: {8}.*\n)*? {8}timeout-minutes: 15\n/);
  });

  it('hands the product_changed answer to Test Explorer from the fan-in, and its needs name the fan-in', () => {
    assert.match(job('test'), /^ {6}product_changed: \$\{\{ steps\.classify\.outputs\.product_changed \}\}$/m);
    assert.doesNotMatch(job('test-runner'), /^ {4}outputs:/m);
    assert.match(job('test-explorer'), /^ {4}needs: \[test, checks\]$/m);
    assert.match(job('test-explorer'), /needs\.test\.outputs\.product_changed/);
  });

  it('uploads the merged record and coverage under today\'s names from the fan-in alone, and each runner\'s under a name of its own', () => {
    assert.match(job('test'), /name: test-selection-record$/m);
    assert.match(job('test'), /name: coverage-reports$/m);
    assert.doesNotMatch(job('test-runner'), /name: test-selection-record$/m);
    assert.doesNotMatch(job('test-runner'), /name: coverage-reports$/m);
    assert.match(job('test-runner'), /name: test-selection-record-\$\{\{ matrix\.shard \}\}$/m);
    assert.match(job('test-runner'), /name: coverage-reports-\$\{\{ matrix\.shard \}\}$/m);
    assert.match(job('test'), /pattern: test-selection-record-\*/);
    assert.match(job('test'), /pattern: coverage-reports-\*/);
  });

  it('uploads coverage only on `main` and only where every runner passed, as the single job did', () => {
    for (const id of ['test-runner', 'test']) {
      const ifs = [...job(id).matchAll(/^ {8}if: (.*)$/gm)].map((match) => match[1]).filter((condition) => /coverage|success\(\)/.test(condition) && condition.includes('push'));
      assert.ok(ifs.length > 0, `${id} has no coverage steps gated on a push`);
      assert.ok(ifs.every((condition) => condition.includes('success()')), `${id}: ${ifs.join(' | ')}`);
    }
  });

  it('lets a re-run runner replace its first attempt\'s record and coverage, and the fan-in replace the merged ones', () => {
    assert.match(job('test-runner'), /name: test-selection-record-\$\{\{ matrix\.shard \}\}\n(?: {10}.*\n)*? {10}overwrite: true\n/, 'a runner\'s record upload does not overwrite');
    assert.match(job('test-runner'), /name: coverage-reports-\$\{\{ matrix\.shard \}\}\n(?: {10}.*\n)*? {10}overwrite: true\n/, 'a runner\'s coverage upload does not overwrite');
    assert.match(job('test'), /name: test-selection-record\n(?: {10}.*\n)*? {10}overwrite: true\n/, 'the merged record upload does not overwrite');
    assert.match(job('test'), /name: coverage-reports\n(?: {10}.*\n)*? {10}overwrite: true\n/, 'the merged coverage upload does not overwrite');
  });
});
