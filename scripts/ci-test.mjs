#!/usr/bin/env node
//
// The Test job's own step (.github/workflows/ci.yml): works out which
// packages exist (testablePackages, scripts/lib/workspace.mjs) and what runs
// for each (planTests, scripts/lib/test-shards.mjs), takes the share
// TEST_RUNNER names of it (dealPlan, beside it; the whole plan where it is
// unset), and runs it. Those decisions are tested there without a checkout or
// a real workspace; this is orchestration only, the same split
// bundle-budget.mjs and dev.mjs use.
//
// What changed decides nothing here: every run runs every test. The merge-base
// and the changed files are read for the record alone, by
// scripts/lib/merge-base.mjs, which needs enough history for HEAD's first
// parent to be present: what the Test job's checkout step asks for with
// fetch-depth: 0.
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
import { keepTimes, judgeChange } from './lib/test-times-run.mjs';
import { vitestRecords } from './lib/test-times.mjs';
import { TEST_RUNNERS, dealPlan, parseRunner, planTests, shardArgs } from './lib/test-shards.mjs';
import { testablePackages } from './lib/workspace.mjs';
import { paint, pnpmWorkspaceList, start } from './lib/processes.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const reporter = join(root, 'scripts', 'lib', 'vitest-record-reporter.mjs');

// Where the record of this run goes (test-record.mjs), uploaded by the Test job.
const recordDir = process.env.TEST_RECORD_DIR ?? join(root, 'test-record');
const reportFor = (pkg) => join(recordDir, 'reports', `${pkg.suite.replace(/[^\w.-]/g, '_')}.json`);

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
const plan = dealPlan(planTests({ event, packages }), runner);

if (runner !== null) console.log(paint('2', `Runner ${runner} of ${TEST_RUNNERS}:`));
for (const pkg of plan.packages) console.log(paint('2', `  ${pkg.suite}${pkg.shard ? ` (part ${pkg.shard.index} of ${pkg.shard.count})` : ''}`));

const COLORS = ['36', '35', '33', '32', '31', '34'];

/** Runs one suite; resolves with its exit code, never rejects. */
function runOne(pkg, index) {
  // --includeTaskLocation gives each test's line, which says what a change to a file edits (test-times.mjs).
  const args = ['--filter', pkg.name, pkg.script, ...shardArgs(pkg)];
  // Our own reporter beside Vitest's usual ones (github-actions only where
  // GITHUB_ACTIONS is set, which is what Vitest itself adds by default), so
  // the record of what ran is written by the process that ran it.
  args.push('--includeTaskLocation', '--reporter=default', ...(process.env.GITHUB_ACTIONS ? ['--reporter=github-actions'] : []), `--reporter=${reporter}`);
  const env = { COCKPIT_TEST_REPORT: reportFor(pkg), COCKPIT_REPO_ROOT: root };
  const child = start(args, pkg.suite, COLORS[index % COLORS.length], root, env);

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
      if (code !== 0) failed.push(pkg.suite);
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
        reports[pkg.suite] = JSON.parse(readFileSync(reportFor(pkg), 'utf8'));
      } catch {
        // No report: that package's process died before writing one, and the record says so.
      }
    }
    const record = buildRecord({ event, baseCommit: mergeBase, changedFiles, plan, reports, runner });
    mkdirSync(recordDir, { recursive: true });
    writeFileSync(join(recordDir, 'record.json'), `${JSON.stringify(record, null, 2)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${renderSummary(record)}\n`);
    // Beside the record, never into the job's result: a slow test is listed and warned about, not failed.
    const slow = slowTests(plan.packages.map((pkg) => pkg.suite), reports);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${renderSlowTests(slow)}\n`);
    const warning = slowTestsWarning(slow);
    if (warning) console.log(warning);
  } catch (error) {
    console.error(paint('33', `\nThe test selection record could not be written (${error.message}); this run's result is unchanged.`));
    if (process.env.GITHUB_ACTIONS) console.log(`::warning::The test selection record is missing from this run: ${error.message}`);
  }
}
writeRecord();

/** This run's test times, one record per test of the suites that were read. */
function timesOfRun() {
  return plan.packages.flatMap((pkg) => {
    try {
      return vitestRecords(pkg.suite, JSON.parse(readFileSync(reportFor(pkg), 'utf8')).timings ?? []);
    } catch {
      return [];
    }
  });
}
/** Text as a workflow command takes it, which ends at a line break. */
const commandText = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const warnTimes = (message) => {
  console.error(paint('33', `\n${message}`));
  if (process.env.GITHUB_ACTIONS) console.log(`::warning::${commandText(message)}`);
};
// On `main` the times are kept for the merge check to compare; on a pull request the tests the change adds or edits are held to their limit.
if (event === 'push') keepTimes(join(root, 'test-times', 'times.json'), timesOfRun(), warnTimes);
else if (event === 'pull_request') {
  const tooSlow = judgeChange({ root, records: timesOfRun(), mergeBase, warn: warnTimes, say: (message) => console.log(paint('2', message)) });
  if (tooSlow) {
    console.error(paint('31', `\n${tooSlow}`));
    if (process.env.GITHUB_ACTIONS) console.log(`::error::${commandText(tooSlow)}`);
    process.exitCode = 1;
  }
}
if (failed.length > 0) {
  console.error(paint('31', `\n${failed.join(', ')} failed.`));
  // process.exitCode rather than process.exit(): stdout/stderr are pipes on
  // CI, where a write is asynchronous - process.exit() can end the process
  // before this line (or a slower child's last buffered line) has actually
  // been flushed, losing exactly the output a failed run needs read.
  process.exitCode = 1;
}
