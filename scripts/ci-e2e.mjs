#!/usr/bin/env node
//
// The E2E (F3) job's own step (.github/workflows/ci.yml): places the diff
// (scripts/lib/merge-base.mjs), decides with planE2eRun
// (scripts/lib/e2e-selection.mjs) whether to run every test or the areas the
// diff touches plus one basic test from each other area, and runs Playwright
// with a `--test-list` of the tests chosen. The decision is tested there
// without a browser; this is orchestration only, the split scripts/ci-test.mjs
// uses.
//
// The package test files' areas are read here with the test explorer's own
// parser, only for the files a change reaches and inside the same `try` as the
// plan, so a parser that cannot be loaded is a full run. The log names the
// areas run in full, how many basic tests run beside them, and every changed
// file that placed no area, with why.
//
// Reproducing a selection by hand: `GITHUB_EVENT_NAME=pull_request` on a
// checkout of a pull request's merge commit.
//
// `E2E_SHARD=2/4` runs the second of four shards: every shard plans the same
// selection and runs its round-robin share of the chosen tests
// (scripts/lib/e2e-shards.mjs), as a `--test-list` beside the record. A
// selection is a test list with or without a shard. Where the tests cannot be
// listed, or a title cannot be named in a test list, a selection becomes a full
// run, so the plan and the record say full, and a full run passes Playwright
// `--shard` instead, which runs every test but deals them unevenly. Each shard
// writes its own record, which scripts/ci-e2e-fan-in.mjs merges.
//

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { basicTestOf, walksIn } from './lib/e2e-listing.mjs';
import { buildE2eRecord, parseShard, renderE2eSummary } from './lib/e2e-record.mjs';
import { planE2eRun, REGISTRY } from './lib/e2e-selection.mjs';
import { dealShard, listTests } from './lib/e2e-shards.mjs';
import { placeMergeBase } from './lib/merge-base.mjs';
import { paint } from './lib/processes.mjs';
import { judgeChange, keepTimes } from './lib/test-times-run.mjs';
import { playwrightRecords } from './lib/test-times.mjs';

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
// What narrows the run, as Playwright options: `--shard` until the tests are listed below, so a listing that fails still runs every test.
let listArgs = shard ? [`--shard=${shard.index}/${shard.total}`] : [];

/** Runs Playwright with `args`, output inherited and a JSON report beside it for the record; returns its exit code. */
function playwright(args) {
  const all = [`--reporter=${process.env.CI ? 'github,list' : 'list'},json,${setAsideReporter}`, ...listArgs, ...args];
  const quoted = shell ? all.map((arg) => (/[\s|()]/.test(arg) ? `"${arg}"` : arg)) : all;
  const env = { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile };
  return spawnSync('pnpm', ['exec', 'playwright', 'test', ...quoted], { cwd: root, stdio: 'inherit', shell, env }).status ?? 1;
}

const event = process.env.GITHUB_EVENT_NAME ?? '';
const { mergeBase, changedFiles } = placeMergeBase(event, (args) => capture('git', args), (message) => console.error(paint('33', message)));

mkdirSync(recordDir, { recursive: true });
rmSync(reportFile, { force: true });

/** Writes `lines` as the test list and narrows the run to it. */
function useTestList(lines) {
  writeFileSync(testListFile, lines.length > 0 ? `${lines.join('\n')}\n` : '');
  listArgs = [`--test-list=${testListFile}`];
}

/**
 * Writes this shard's round-robin share of every test as a test list; where it
 * cannot, warns and leaves `--shard`. Never throws, so a deal that fails never
 * changes what runs.
 */
function dealThisShard(listing) {
  if (!shard) return;
  try {
    if (!listing) throw new Error('the tests could not be listed');
    const { lines, reason } = dealShard(listing, shard);
    if (!lines) throw new Error(reason);
    useTestList(lines);
    console.log(paint('2', `Shard ${shard.index} of ${shard.total} is dealt ${lines.length} tests, one in every ${shard.total}.`));
  } catch (error) {
    const message = `Could not deal this shard its tests (${error.message}); Playwright's --shard deals them instead, unevenly.`;
    console.error(paint('33', message));
    // A workflow command ends at a line break, which a test's title can hold.
    if (process.env.GITHUB_ACTIONS) console.log(`::warning::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  }
}

/** The test files of every workspace package, and how to read the areas one is written under, with the test explorer's own functions. */
async function packageTests() {
  const { workspacePackages, testFiles } = await import('../tools/test-explorer/src/analyze/workspace.js');
  const { levelForTestFile, extractRules } = await import('../tools/test-explorer/src/analyze/rules.js');
  const { parseFile } = await import('../tools/test-explorer/src/analyze/ast.js');
  const testPaths = workspacePackages(root).flatMap((dir) => testFiles(root, dir).map(({ file }) => file));
  /** The areas the tests of one file are written under, with how many each. */
  const areasIn = (path) => {
    const { source } = parseFile(join(root, path));
    const counts = new Map();
    for (const rule of extractRules(source, path, levelForTestFile(path) ?? 'L1').rules) counts.set(rule.concept, (counts.get(rule.concept) ?? 0) + rule.cases.length);
    return counts;
  };
  return { testPaths, areasIn };
}

/** The area keys the registry held at the merge-base, or null where it cannot be read. */
function areasAtMergeBase() {
  try {
    return JSON.parse(capture('git', ['show', `${mergeBase}:${REGISTRY}`])).concepts.map((concept) => concept.key);
  } catch {
    return null;
  }
}

/** Which tests of the listing a selected plan runs: all of its areas', on both devices, and each basic test on a desktop. */
const selectionIncluder = (plan) => {
  const areas = new Set(plan.areas);
  const basic = new Set(plan.basic.map((each) => each.test));
  return (walk) => areas.has(walk.titles[0]) || (walk.project === 'desktop' && basic.has(basicTestOf({ where: walk.file, walk: walk.titles.join(' › ') })));
};

let plan;
let walks = [];
let listing = null;
try {
  // Inside the `try`: what cannot be read is a full run, never a smaller one.
  const { concepts } = JSON.parse(readFileSync(join(root, REGISTRY), 'utf8'));
  // `--list` starts no stack and needs no browser (scripts/e2e-basic-tests.mjs).
  listing = JSON.parse(capture('pnpm', ['exec', 'playwright', 'test', '--list', '--reporter=json']));
  walks = walksIn(listing);
  const { testPaths, areasIn } = await packageTests();
  const previousAreas = changedFiles.includes(REGISTRY) && mergeBase ? areasAtMergeBase() : undefined;
  plan = planE2eRun({ event, mergeBase, changedFiles, concepts, walks, testPaths, areasIn, previousAreas });

  if (plan.mode === 'selected') {
    const { lines, reason } = shard ? dealShard(listing, shard, selectionIncluder(plan)) : listTests(listing, selectionIncluder(plan));
    if (!lines) plan = { mode: 'full', reason, forced: { rule: 'the tests cannot be listed', path: null } };
    else useTestList(lines);
  }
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
  dealThisShard(listing);
  code = playwright([]);
} else {
  const named = plan.unplaced.map((each) => `  ${each.path}: ${each.reason}`);
  console.log(paint('2', `Running the browser tests of ${plan.areas.join(', ') || 'no area'} in full, and ${plan.basic.length} basic ${plan.basic.length === 1 ? 'test' : 'tests'} from the other areas.`));
  for (const line of named) console.log(paint('2', line));
  if (plan.areas.length + plan.basic.length === 0) console.log(paint('2', 'The listing holds no test under an area; nothing to run.'));
  else code = playwright([]);
}

writeRecord();

/** The times of this run's tests, from the report Playwright wrote; none where it wrote none. */
function timesOfRun() {
  try {
    return playwrightRecords(JSON.parse(readFileSync(reportFile, 'utf8')));
  } catch {
    return [];
  }
}
/** Text as a workflow command takes it, which ends at a line break. */
const commandText = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const warnTimes = (message) => {
  console.error(paint('33', `\n${message}`));
  if (process.env.GITHUB_ACTIONS) console.log(`::warning::${commandText(message)}`);
};
// On `main` the times are kept for the merge check to compare; on a pull request the tests the change adds or edits are held to their limit.
if (event === 'push') keepTimes(join(root, 'e2e-times', 'times.json'), timesOfRun(), warnTimes);
else if (event === 'pull_request') {
  const tooSlow = judgeChange({ root, records: timesOfRun(), mergeBase, warn: warnTimes, say: (message) => console.log(paint('2', message)) });
  if (tooSlow) {
    console.error(paint('31', `\n${tooSlow}`));
    if (process.env.GITHUB_ACTIONS) console.log(`::error::${commandText(tooSlow)}`);
    if (code === 0) code = 1;
  }
}
// process.exitCode rather than process.exit(): stdout is a pipe on CI, where a
// write is asynchronous, and the summary above must be flushed first.
process.exitCode = code;
