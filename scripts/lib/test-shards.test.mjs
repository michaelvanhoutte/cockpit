//
// Unit tests for what the Test job runs and how it is dealt across its runners
// (scripts/lib/test-shards.mjs), and for the workflow that runs them
// (.github/workflows/ci.yml).
//

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { API_ON_CLOUDFLARE, API_PACKAGE, TEST_RUNNERS, dealPlan, parseRunner, planTests, runnersOf, shardArgs } from './test-shards.mjs';

const PACKAGES = [
  { name: '@cockpit/shared', dir: 'packages/shared' },
  { name: API_PACKAGE, dir: 'apps/api' },
  { name: '@cockpit/web', dir: 'apps/web' },
  { name: '@harness-monitor/worker', dir: 'apps/harness-monitor' },
  { name: '@cockpit/stability', dir: 'tools/ci-stability' },
];

const push = planTests({ event: 'push', packages: PACKAGES });
const pullRequest = planTests({ event: 'pull_request', packages: PACKAGES });
const runners = Array.from({ length: TEST_RUNNERS }, (_, at) => at + 1);
/** Every suite of `plan` as the runners take it: `[suite, runner, part]`. */
const dealt = (plan) => runners.flatMap((runner) => dealPlan(plan, runner).packages.map((pkg) => [pkg.suite, runner, pkg.shard ? `${pkg.shard.index}/${pkg.shard.count}` : 'whole']));

describe('A run runs every test', () => {
  it('on a pull request: every package\'s plain tests, and the API\'s on the simulation beside them', () => {
    assert.deepEqual(pullRequest.packages.map((pkg) => [pkg.suite, pkg.script]), [...PACKAGES.map((pkg) => [pkg.name, 'test']), [API_ON_CLOUDFLARE, 'test:before-merge']]);
    assert.ok(pullRequest.packages.every((pkg) => pkg.mode === 'full' && pkg.reason === null));
  });

  it('on a push to `main`: every package instrumented, the API\'s once, on the simulation', () => {
    assert.deepEqual(push.packages.map((pkg) => [pkg.suite, pkg.script]), PACKAGES.map((pkg) => [pkg.name, 'test:coverage']));
    const scripts = JSON.parse(readFileSync(fileURLToPath(new URL('../../apps/api/package.json', import.meta.url)), 'utf8')).scripts;
    for (const script of ['test:coverage', 'test:before-merge']) assert.match(scripts[script], /--config vitest\.simulation\.config\.ts/, script);
    assert.doesNotMatch(scripts.test, /simulation/);
  });

  it('refuses a run with no package list rather than running nothing', () => {
    assert.throws(() => planTests({ event: 'push' }), /needs the workspace package list/);
  });
});

describe('Every test a run runs, runs on exactly one runner', () => {
  it('each suite is dealt whole to one runner, or in parts that together are all of it', () => {
    for (const plan of [push, pullRequest]) {
      const deal = dealt(plan);
      assert.deepEqual([...new Set(deal.map(([suite]) => suite))].sort(), plan.packages.map((pkg) => pkg.suite).sort());
      for (const { suite } of plan.packages) {
        const parts = deal.filter(([name]) => name === suite).map(([, , part]) => part);
        assert.deepEqual(parts, parts.length === 1 ? ['whole'] : parts.map((_, at) => `${at + 1}/${parts.length}`), suite);
      }
      for (const runner of runners) assert.ok(deal.some(([, on]) => on === runner), `runner ${runner} has nothing to run`);
    }
  });

  it('a package added to the workspace runs on one runner, never on none', () => {
    for (const event of ['push', 'pull_request']) {
      const plan = planTests({ event, packages: [...PACKAGES, { name: '@cockpit/brand-new', dir: 'packages/brand-new' }] });
      assert.equal(dealt(plan).filter(([suite]) => suite === '@cockpit/brand-new').length, 1);
      assert.equal(runnersOf('@cockpit/brand-new', event).length, 1);
    }
  });

  it('a package\'s runners are every one that runs any of its tests', () => {
    for (const [event, plan] of [['push', push], ['pull_request', pullRequest]]) {
      for (const { name } of PACKAGES) {
        const on = runners.filter((runner) => dealPlan(plan, runner).packages.some((pkg) => pkg.name === name));
        assert.deepEqual(runnersOf(name, event), on, `${event} ${name}`);
      }
    }
  });

  it('a runner dealt nothing has an empty plan, which passes', () => {
    const withoutApi = planTests({ event: 'push', packages: PACKAGES.filter((pkg) => pkg.name !== API_PACKAGE) });
    for (const runner of [1, 2, 3]) assert.deepEqual(dealPlan(withoutApi, runner).packages, []);
  });

  it('no runner named, as in a local run: the whole plan', () => {
    assert.equal(dealPlan(push, parseRunner(undefined)), push);
    assert.equal(parseRunner(''), null);
  });

  it('a runner outside 1 to the last, or malformed, is refused naming it', () => {
    for (const value of ['0', String(TEST_RUNNERS + 1), 'two', '1/4', '-1', '2.5', ' 2']) {
      assert.throws(() => parseRunner(value), (error) => error.message.includes(`"${value}"`), value);
    }
    assert.deepEqual(['1', '2', '3', '4'].map(parseRunner), [1, 2, 3, 4]);
  });

  it('hands Vitest the part that is this runner\'s, and nothing for a suite that runs whole', () => {
    assert.deepEqual(shardArgs(dealPlan(push, 2).packages[0]), ['--shard=2/3']);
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
