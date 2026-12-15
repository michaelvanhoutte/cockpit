#!/usr/bin/env node
//
// The E2E (F3) job's own step (.github/workflows/ci.yml): places the diff
// (scripts/lib/merge-base.mjs), decides with planE2eRun
// (scripts/lib/e2e-selection.mjs) whether to run every test or only the areas
// the diff touches, and runs Playwright with the matching `--grep`. The
// decision is tested there without a browser; this is orchestration only, the
// split scripts/ci-test.mjs uses.
//
// The import graph (scripts/lib/import-graph.mjs) is read here, inside the same
// `try` as the plan, and its size and unresolved imports are logged.
//
// Reproducing a selection by hand: `GITHUB_EVENT_NAME=pull_request` on a
// checkout of a pull request's merge commit.
//
// `E2E_SHARD=2/4` runs the second of four shards: every shard plans the same
// selection and runs its round-robin share of the selected tests
// (scripts/lib/e2e-shards.mjs), as a `--test-list` beside the record. Where the
// tests cannot be listed, or a title cannot be named in a test list, it passes
// Playwright `--shard` instead, which runs every test but deals them unevenly. A shard dealt no test passes: Playwright
// exits 0 for an empty shard, and the plan has already ruled out a selection
// that matches no test anywhere. Each shard writes its own record, which
// scripts/ci-e2e-fan-in.mjs merges.
//

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { walksIn } from './lib/e2e-ceilings.mjs';
import { buildE2eRecord, parseShard, renderE2eSummary } from './lib/e2e-record.mjs';
import { planE2eRun } from './lib/e2e-selection.mjs';
import { dealShard } from './lib/e2e-shards.mjs';
import { packagesOf, readImportGraph } from './lib/import-graph.mjs';
import { placeMergeBase } from './lib/merge-base.mjs';
import { paint, pnpmWorkspaceList } from './lib/processes.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shell = process.platform === 'win32';

/** Trimmed stdout from `file args...`, run in `root`. Throws on a non-zero exit. */
function capture(file, args) {
  return execFileSync(file, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell, stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

// Where the record of this run goes (e2e-record.mjs), uploaded by the E2E job.
const recordDir = process.env.E2E_RECORD_DIR ?? join(root, 'e2e-record');
const reportFile = join(recordDir, 'playwright.json');
// Named on the command line below, which replaces playwright.config.ts's own reporters: it says which tests the set-aside list left out.
const setAsideReporter = './scripts/lib/playwright-set-aside-reporter.mjs';
// Throws on a value that is not a shard, so a typo fails the job rather than running every test on every shard.
const shard = parseShard(process.env.E2E_SHARD);

const testListFile = join(recordDir, 'shard-tests.txt');
// This shard's share as Playwright options, set once the tests are listed below: `--shard` until then, so a listing that fails still runs every test.
let shardArgs = shard ? [`--shard=${shard.index}/${shard.total}`] : [];

/** Runs Playwright with `args`, output inherited and a JSON report beside it for the record; returns its exit code. */
function playwright(args) {
  const all = [`--reporter=${process.env.CI ? 'github,list' : 'list'},json,${setAsideReporter}`, ...shardArgs, ...args];
  const quoted = shell ? all.map((arg) => (/[\s|()]/.test(arg) ? `"${arg}"` : arg)) : all;
  const env = { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile };
  return spawnSync('pnpm', ['exec', 'playwright', 'test', ...quoted], { cwd: root, stdio: 'inherit', shell, env }).status ?? 1;
}

const event = process.env.GITHUB_EVENT_NAME ?? '';
const { mergeBase, changedFiles } = placeMergeBase(event, (args) => capture('git', args), (message) => console.error(paint('33', message)));

/** The graph's size and what it could not read, on one line, naming each unresolved specifier and computed import so a miss is traceable from the log. */
function graphLine({ filesRead, unresolved, computedImports }, ms) {
  const named = [
    ...unresolved.map(({ importer, specifier }) => `${importer} imports ${specifier}`),
    ...computedImports.map(({ file, line }) => `${file}:${line} imports a computed specifier`),
  ];
  const counts = `${filesRead} files read, ${unresolved.length} unresolved specifiers, ${computedImports.length} computed imports, in ${(ms / 1000).toFixed(1)}s`;
  return [`Import graph: ${counts}${named.length > 0 ? ':' : '.'}`, ...named.map((line) => `  ${line}`)].join('\n');
}

mkdirSync(recordDir, { recursive: true });
rmSync(reportFile, { force: true });

/**
 * Writes this shard's round-robin share of the tests `grep` selects (every test
 * where it is absent) as a test list, and runs that; where it cannot, warns and
 * leaves `--shard`. The selection is listed by Playwright itself, so the deal is
 * over exactly the tests its `--grep` runs. Never throws, so a deal that fails
 * never changes what runs.
 */
function dealThisShard(listing, grep) {
  if (!shard) return;
  try {
    if (!listing) throw new Error('the tests could not be listed');
    const selected = grep ? JSON.parse(capture('pnpm', ['exec', 'playwright', 'test', '--list', '--reporter=json', '--grep', shell ? `"${grep}"` : grep])) : listing;
    const { lines, reason } = dealShard(selected, shard);
    if (!lines) throw new Error(reason);
    writeFileSync(testListFile, lines.length > 0 ? `${lines.join('\n')}\n` : '');
    shardArgs = [`--test-list=${testListFile}`];
    console.log(paint('2', `Shard ${shard.index} of ${shard.total} is dealt ${lines.length} tests, one in every ${shard.total}.`));
  } catch (error) {
    const message = `Could not deal this shard its tests (${error.message}); Playwright's --shard deals them instead, unevenly.`;
    console.error(paint('33', message));
    // A workflow command ends at a line break, which a test's title can hold.
    if (process.env.GITHUB_ACTIONS) console.log(`::warning::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  }
}

let plan;
let walks = [];
let listing = null;
try {
  // Inside the `try`: a graph that cannot be built is a full run, never a smaller one.
  const started = performance.now();
  const graph = readImportGraph(root, packagesOf(pnpmWorkspaceList(root), root));
  console.log(paint('2', graphLine(graph, performance.now() - started)));
  const { concepts } = JSON.parse(readFileSync(join(root, 'tools/test-explorer/concepts.json'), 'utf8'));
  // `--list` starts no stack and needs no browser (scripts/e2e-ceilings.mjs).
  listing = JSON.parse(capture('pnpm', ['exec', 'playwright', 'test', '--list', '--reporter=json']));
  walks = walksIn(listing);
  plan = planE2eRun({ event, mergeBase, changedFiles, concepts, walks, graph });
} catch (error) {
  // A selection that cannot be made is never a reason to run less.
  console.error(paint('33', `Could not plan a selection (${error.message}); running every test.`));
  plan = { mode: 'full', reason: 'the selection failed', forced: { rule: 'the selection failed', path: null } };
}

/**
 * Writes the record and its step summary. Never throws and never touches the
 * exit code: what the tests made the job is what it stays, and a record that
 * could not be written is a warning saying so ("recording never changes the
 * job's outcome", issue 539, which this follows).
 */
function writeRecord() {
  try {
    let report = null;
    try {
      report = JSON.parse(readFileSync(reportFile, 'utf8'));
    } catch {
      // No report: Playwright died before writing one, and the record says so.
    }
    const record = buildE2eRecord({ event, baseCommit: mergeBase, changedFiles, plan, walks, report, shard });
    writeFileSync(join(recordDir, 'record.json'), `${JSON.stringify(record, null, 2)}\n`);
    // A shard's own table would list every spec it was not dealt as not run; the fan-in's merged one is the table to read.
    const summary = shard ? `## E2E shard ${shard.index} of ${shard.total}\n\nWas dealt ${record.shard.walks ?? 'an unknown number of'} tests.` : renderE2eSummary(record);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  } catch (error) {
    console.error(paint('33', `\nThe E2E selection record could not be written (${error.message}); this run's result is unchanged.`));
    if (process.env.GITHUB_ACTIONS) console.log(`::warning::The E2E selection record is missing from this run: ${error.message}`);
  }
}

let code = 0;
if (plan.mode === 'full') {
  console.log(paint('2', `Running every browser test (${plan.reason}).`));
  dealThisShard(listing, null);
  code = playwright([]);
} else if (!plan.grep) {
  console.log(paint('2', `The diff touches no area that owns a browser test (${plan.areas.join(', ') || 'none'}); nothing to run.`));
  for (const path of plan.unplaced) console.log(paint('2', `  ${path}: nothing imports it`));
} else {
  console.log(paint('2', `Running the browser tests of ${plan.areas.join(', ')}.`));
  dealThisShard(listing, plan.grep);
  code = playwright(['--grep', plan.grep]);
}

writeRecord();
// process.exitCode rather than process.exit(): stdout is a pipe on CI, where a
// write is asynchronous, and the summary above must be flushed first.
process.exitCode = code;
