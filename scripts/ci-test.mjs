#!/usr/bin/env node
//
// The Test job's own step (.github/workflows/ci.yml): works out which
// packages exist and what changed, decides what each one runs with
// testablePackages (scripts/lib/workspace.mjs) and planTestRun
// (scripts/lib/test-selection.mjs), takes the share TEST_RUNNER names of it
// (dealPlan, scripts/lib/test-shards.mjs; the whole plan where it is unset),
// and runs it. Both decisions are tested
// there without a checkout or a real workspace; this is orchestration only,
// the same split bundle-budget.mjs and dev.mjs use.
//
// The merge-base is placed by scripts/lib/merge-base.mjs, which needs enough
// history for HEAD's first parent to be present: what the Test job's checkout
// step asks for with fetch-depth: 0. A git command failing there falls back to
// running every package in full.
//
// Packages run concurrently, up to a limit, all of them always to completion
// rather than one at a time stopping at the first failure: `pnpm -r test`,
// what this replaces, defaults to running independent packages in parallel
// too, and a sequential stop-on-first-failure loop would report fewer
// failures per push than the command it replaces did. Unbounded concurrency
// was tried first and cost a real CI run: five vitest processes at once
// (apps/api's own workerd runtime among them) starved a fully-mocked,
// five-second-budget tools/ci-stability test of CPU on a standard GitHub
// runner, timing it out on nothing it was actually waiting on - a genuine
// regression `pnpm -r`'s own bounded concurrency never produced. The cap
// below is what keeps the speed this exists for without reproducing that.
//

import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { placeMergeBase } from './lib/merge-base.mjs';
import { buildRecord, renderSlowTests, renderSummary, slowTests, slowTestsWarning } from './lib/test-record.mjs';
import { planTestRun } from './lib/test-selection.mjs';
import { TEST_RUNNERS, dealPlan, parseRunner, shardArgs } from './lib/test-shards.mjs';
import { testablePackages } from './lib/workspace.mjs';
import { paint, pnpmWorkspaceList, start } from './lib/processes.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const reporter = join(root, 'scripts', 'lib', 'vitest-record-reporter.mjs');

// Where the record of this run goes (test-record.mjs), uploaded by the Test job.
const recordDir = process.env.TEST_RECORD_DIR ?? join(root, 'test-record');
const reportFor = (pkg) => join(recordDir, 'reports', `${pkg.name.replace(/[^\w.-]/g, '_')}.json`);

/** Trimmed stdout from `file args...`, run in `root`. Throws with its stderr on a non-zero exit or a spawn failure. */
function capture(file, args) {
  const result = spawnSync(file, args, { cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} ${args.join(' ')} failed: ${(result.stderr ?? '').trim() || `exit ${result.status}`}`);
  return result.stdout.trim();
}

const git = (args) => capture('git', args);

const place = (event) => placeMergeBase(event, git, (message) => console.error(paint('33', message)));

let packages;
try {
  packages = testablePackages(pnpmWorkspaceList(root), (pkgPath) => JSON.parse(readFileSync(join(pkgPath, 'package.json'), 'utf8')), root);
} catch (error) {
  console.error(paint('31', `\nCould not read the workspace: ${error.message}`));
  process.exit(1);
}

let runner;
try {
  runner = parseRunner(process.env.TEST_RUNNER);
} catch (error) {
  console.error(paint('31', `\n${error.message}`));
  process.exit(1);
}

const event = process.env.GITHUB_EVENT_NAME ?? '';
const { mergeBase, changedFiles } = place(event);
// Every runner works out the same plan, then takes its own share of it; with no
// runner named the whole plan runs here, as a local run does.
const plan = dealPlan(planTestRun({ event, mergeBase, changedFiles, packages }), runner);

if (runner !== null) console.log(paint('2', `Runner ${runner} of ${TEST_RUNNERS}:`));
console.log(
  plan.packages.some((pkg) => pkg.mode === 'changed')
    ? paint('2', `Selecting tests against the merge-base with main, ${mergeBase.slice(0, 7)}:`)
    : paint('2', 'Running every package’s tests in full:'),
);
for (const pkg of plan.packages) console.log(paint('2', `  ${pkg.name}: ${pkg.mode}${pkg.shard ? ` (part ${pkg.shard.index} of ${pkg.shard.count})` : ''}`));

const COLORS = ['36', '35', '33', '32', '31', '34'];

/** Runs one package's suite; resolves with its exit code, never rejects. */
function runOne(pkg, index) {
  // pkg.script is test:coverage on a push to main, so the suite runs once for
  // both this gate and test-explorer's coverage columns ("Run the suite once
  // in CI, not once to gate and once to measure", issue 289), and plain test
  // on a pull request, where that report is not published ("Stop
  // instrumenting coverage on a pull request's test run", issue 508).
  const args = ['--filter', pkg.name, pkg.script];
  // --passWithNoTests: a package the PR never touches routinely has zero
  // files left once --changed narrows it. Vitest 4's own default already
  // exits 0 for that (confirmed by hand against this repo's pinned version -
  // "No test files found, exiting with code 0"), but nothing pins that
  // default, and the one time it changes upstream is not a moment to
  // discover a package the PR never touched failing the job on its behalf.
  if (pkg.mode === 'changed') args.push('--changed', mergeBase, '--passWithNoTests');
  // A part of the package's suite, dealt by Vitest after the selection above
  // narrows it (scripts/lib/test-shards.mjs).
  args.push(...shardArgs(pkg));
  // Our own reporter beside Vitest's usual ones (github-actions only where
  // GITHUB_ACTIONS is set, which is what Vitest itself adds by default), so
  // the record of what ran is written by the process that ran it.
  args.push('--reporter=default', ...(process.env.GITHUB_ACTIONS ? ['--reporter=github-actions'] : []), `--reporter=${reporter}`);
  const env = { COCKPIT_TEST_REPORT: reportFor(pkg), COCKPIT_REPO_ROOT: root, ...(pkg.mode === 'changed' ? { COCKPIT_TEST_GRAPH: '1' } : {}) };
  const child = start(args, `${pkg.name} (${pkg.mode})`, COLORS[index % COLORS.length], root, env);

  return new Promise((resolve) => {
    let settled = false;
    // A child can fire both 'error' and 'close' for the same failure (a spawn
    // error such as a missing binary does, on POSIX) - counted once.
    const settle = (code) => {
      if (settled) return;
      settled = true;
      resolve(code ?? 1);
    };
    // Defensive, as supervise() in processes.mjs is: a child that exited
    // before this listener attached would otherwise never settle.
    if (child.exitCode !== null || child.signalCode !== null) settle(child.exitCode ?? 1);
    // 'close', not 'exit': what guarantees start()'s buffered last line has
    // actually been printed before this package is considered done.
    else {
      child.on('close', settle);
      child.on('error', () => settle(1));
    }
  });
}

/**
 * Runs every package to completion - never short-circuits on the first
 * failure - at most `limit` at once, and names the ones that failed.
 *
 * A fixed-size pool of workers pulling from a shared queue, rather than
 * starting everything and letting the OS schedule it: that is exactly what
 * ran five processes at once and starved a lightweight test of CPU on a real
 * runner (see this file's own top comment). `Math.max(1, cpus().length - 1)`
 * leaves one core for the runner itself, capped at packages.length so a
 * five-core box does not still open a worker with nothing left to pull.
 */
async function runAll(allPackages) {
  const queue = [...allPackages];
  const failed = [];
  const limit = Math.max(1, Math.min(allPackages.length, cpus().length - 1));

  async function worker() {
    for (let pkg = queue.shift(); pkg; pkg = queue.shift()) {
      const code = await runOne(pkg, allPackages.indexOf(pkg));
      if (code !== 0) failed.push(pkg.name);
    }
  }

  await Promise.all(Array.from({ length: limit }, worker));
  return failed;
}

rmSync(join(recordDir, 'reports'), { recursive: true, force: true });
const failed = await runAll(plan.packages);

/**
 * Writes the record and its step summary. Never throws and never touches the
 * exit code: what the tests made the job is what it stays, and a record that
 * could not be written is a warning saying so ("recording never changes the
 * job's outcome", issue 539).
 */
function writeRecord() {
  try {
    const reports = {};
    for (const pkg of plan.packages) {
      try {
        reports[pkg.name] = JSON.parse(readFileSync(reportFor(pkg), 'utf8'));
      } catch {
        // No report: that package's process died before writing one, and the record says so.
      }
    }
    const record = buildRecord({ event, baseCommit: mergeBase, changedFiles, plan, reports, runner });
    mkdirSync(recordDir, { recursive: true });
    writeFileSync(join(recordDir, 'record.json'), `${JSON.stringify(record, null, 2)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${renderSummary(record)}\n`);
    // Beside the record, never into the job's result: a slow test is listed and warned about, not failed.
    const slow = slowTests(plan.packages.map((pkg) => pkg.name), reports);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${renderSlowTests(slow)}\n`);
    const warning = slowTestsWarning(slow);
    if (warning) console.log(warning);
  } catch (error) {
    console.error(paint('33', `\nThe test selection record could not be written (${error.message}); this run's result is unchanged.`));
    if (process.env.GITHUB_ACTIONS) console.log(`::warning::The test selection record is missing from this run: ${error.message}`);
  }
}
writeRecord();
if (failed.length > 0) {
  console.error(paint('31', `\n${failed.join(', ')} failed.`));
  // process.exitCode rather than process.exit(): stdout/stderr are pipes on
  // CI, where a write is asynchronous - process.exit() can end the process
  // before this line (or a slower child's last buffered line) has actually
  // been flushed, losing exactly the output a failed run needs read.
  process.exitCode = 1;
}
