#!/usr/bin/env node
//
// The I/O around scripts/lib/merge-recheck.mjs, which holds every decision and
// says how the base CI tested is found. /build runs this with the pull request
// number before every merge it makes and merges only on exit 0.
//
// Runs the type check and the web build with its bundle gate, never a test. Before
// either, and on every merge, it holds the pull request to the limit on test time
// (scripts/lib/test-time-limit.mjs): what the Harness Monitor says the last rounds took,
// and what the pull request changes.
//
// Usage: node scripts/merge-recheck.mjs <pull request number>
//
// Exit 0: nothing to re-check, or the re-check passed. Exit 1: refused, with
// what failed on the last line - merge main in and fix. Exit 2: could not
// re-check (no CI run for the head yet, or a fetch, gh call or install
// failed) - fix that cause and run it again, since merging main fixes
// nothing there. Exit 3: refused by the limit on test time, or for raising a limit
// on a document's length (scripts/lib/document-limits.mjs), which merging main
// in does not change - bring the tests faster, or have the engineer decide. Nothing is committed or pushed, and this
// session's branch and working tree are never touched: the merge exists in a
// temporary worktree under the OS temp directory, removed afterwards and
// cleared first if a killed run left it.
//

import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { baseFromCheckoutLog, completeHistory, gainedPaths, inMergedTree, recheck, WEB_BUILD } from './lib/merge-recheck.mjs';
import { command } from './lib/processes.mjs';
import { LIMITS_FILE, overLimits, refusedRaise } from './lib/document-limits.mjs';
import { checkTestTime, LIMIT_FILE, testTimeFromMonitor, whatGrew } from './lib/test-time-limit.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const number = process.argv[2];
if (!/^\d+$/.test(number ?? '')) {
  console.error('Usage: node scripts/merge-recheck.mjs <pull request number>');
  process.exit(2);
}

// Anything that stops the re-check itself (a failed fetch, gh call or install) is exit 2, never a refusal's 1.
const couldNotCheck = (error) => {
  console.error(`Could not re-check: ${error?.message ?? error}`);
  process.exit(2);
};
process.on('uncaughtException', couldNotCheck);
process.on('unhandledRejection', couldNotCheck);

function sh(file, args, options = {}) {
  const result = spawnSync(file, args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} ${args.join(' ')} failed: ${(result.stderr ?? '').trim() || `exit ${result.status}`}`);
  return result.stdout.trim();
}

const git = (...args) => sh('git', args);
const gh = (...args) => sh('gh', args);

completeHistory(root, ['main', `refs/pull/${number}/head`]);
git('fetch', '--quiet', 'origin', 'main');
git('fetch', '--quiet', 'origin', `refs/pull/${number}/head`);
const head = git('rev-parse', 'FETCH_HEAD');
const tip = git('rev-parse', 'origin/main');

/** The `main` tip the newest pull_request run for `head` merged in, from its checkout log; the branch's merge-base with main where that log cannot be read. Null where no run exists. */
async function testedBase() {
  const runs = JSON.parse(gh('api', `repos/{owner}/{repo}/actions/runs?head_sha=${head}&event=pull_request&per_page=30`, '--jq', '.workflow_runs'));
  if (runs.length === 0) return null;
  const newest = runs.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.run_attempt - a.run_attempt)[0];
  // Any job that ran checked the merge out; a skipped one has no log, so each is tried in turn.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const jobs = JSON.parse(gh('api', `repos/{owner}/{repo}/actions/runs/${newest.id}/jobs?per_page=50`, '--jq', '.jobs'));
      for (const job of jobs.filter((j) => j.conclusion !== 'skipped')) {
        try {
          const base = baseFromCheckoutLog(gh('api', `repos/{owner}/{repo}/actions/jobs/${job.id}/logs`), head);
          if (base) return base;
        } catch {
          // This job's log is unreadable; the next one may not be.
        }
      }
    } catch {
      // Retried once, then the conservative base below.
    }
  }
  console.error('Could not read the base from the CI log; using the branch\'s merge-base with main, which re-checks at least as much.');
  return git('merge-base', head, tip);
}

const dir = join(tmpdir(), 'cockpit-recheck', `${createHash('sha1').update(root).digest('hex').slice(0, 8)}-pr${number}`);

/** Output tail on a failure, so the refusal can be acted on without re-running. */
function tail(text) {
  return String(text).split('\n').slice(-40).join('\n');
}

function pnpm(args, cwd) {
  const { file, args: rest, options } = command(args);
  const result = spawnSync(file, rest, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

async function prepare(where) {
  const started = Date.now();
  const install = pnpm(['install', '--frozen-lockfile', '--prefer-offline'], where);
  console.log(`Installed dependencies in ${((Date.now() - started) / 1000).toFixed(0)}s.`);
  if (!install.ok) throw new Error(`pnpm install failed in the re-check worktree:\n${tail(install.output)}`);
}

async function run(check, where) {
  const started = Date.now();
  let outcome;
  if (check.kind === 'typecheck') outcome = pnpm(['typecheck'], where);
  else if (check.kind === 'bundle') {
    outcome = pnpm(WEB_BUILD, where);
    if (outcome.ok) {
      const gate = spawnSync(process.execPath, ['scripts/bundle-budget.mjs'], { cwd: where, encoding: 'utf8' });
      outcome = { ok: gate.status === 0, output: `${gate.stdout}${gate.stderr}` };
    }
  }
  console.log(`${outcome.ok ? 'ok  ' : 'FAIL'} ${check.kind} ${((Date.now() - started) / 1000).toFixed(0)}s`);
  if (!outcome.ok) console.log(tail(outcome.output));
  return outcome;
}

/** The Harness Monitor's address: the variable where it is set, else the repository's. */
function monitorUrl() {
  const set = (process.env.HARNESS_MONITOR_URL ?? '').trim();
  if (set) return set;
  try {
    const stored = gh('variable', 'get', 'HARNESS_MONITOR_URL').trim();
    if (stored) return stored;
  } catch {
    // Said below.
  }
  throw new Error('HARNESS_MONITOR_URL is not set and the repository variable could not be read');
}

const textAt = (ref, file = LIMIT_FILE) => {
  try {
    return git('show', `${ref}:${file}`);
  } catch {
    return null;
  }
};

/** Every record in the `times.json` files below `dir`. */
function recordsIn(dir) {
  const found = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...recordsIn(path));
    else if (name === 'times.json') found.push(...JSON.parse(readFileSync(path, 'utf8')).records);
  }
  return found;
}

/** The test times `main`'s run kept, from its artifacts, in a temporary folder removed afterwards. */
function timesOfRun(run) {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-times-'));
  try {
    gh('run', 'download', String(run.id), '--pattern', 'test-times-*', '--pattern', 'e2e-times-*', '--dir', dir);
    const records = recordsIn(dir);
    if (records.length === 0) throw new Error(`run ${run.id} kept no test times`);
    return records;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What grew between the newest successful push run on main created at or before `lastUnder` and the newest successful one. */
async function grew(lastUnder) {
  if (!lastUnder) throw new Error('no window of rounds was ever within the limit, so there is no run to compare with');
  const runs = JSON.parse(gh('api', 'repos/{owner}/{repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=100', '--jq', '.workflow_runs')).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const after = runs[0];
  const before = runs.find((run) => Date.parse(run.created_at) <= Date.parse(lastUnder));
  if (!after || !before) throw new Error('no successful run of main was found at that time');
  if (after.id === before.id) throw new Error('the newest successful run of main is the one from when the tests were last within the limit');
  return whatGrew(timesOfRun(before), timesOfRun(after));
}

const raised = refusedRaise({
  // From where the branch left main, so a limit main has lowered since does not read as raised here.
  mainText: textAt(git('merge-base', head, tip), LIMITS_FILE),
  headText: textAt(head, LIMITS_FILE),
  body: gh('api', `repos/{owner}/{repo}/pulls/${number}`, '--jq', '.body // ""'),
});
if (raised) {
  console.error(raised);
  process.exit(3);
}

/** The documents this pull request changes that are over their limit once merged with today's main, since another edit may have used the room. */
function tooLongOnceMerged() {
  const merged = spawnSync('git', ['merge-tree', '--write-tree', tip, head], { cwd: root, encoding: 'utf8' });
  // A conflict is refused below, where the merge itself is made.
  if (merged.status !== 0) return [];
  const tree = merged.stdout.trim();
  const limits = textAt(tree, LIMITS_FILE);
  if (limits === null) return [];
  const documents = git('diff', '--name-only', '-z', '--no-renames', `${tip}...${head}`)
    .split('\0')
    .filter((file) => file.endsWith('.md') && !file.startsWith('poc/'))
    .map((file) => ({ file, source: textAt(tree, file) }))
    .filter(({ source }) => source !== null);
  return overLimits(documents, JSON.parse(limits));
}
const tooLong = tooLongOnceMerged();
if (tooLong.length > 0) {
  console.error(`Refused: too long once merged with today's main. Merge main in and cut:\n  ${tooLong.join('\n  ')}`);
  process.exit(1);
}

const result = await recheck({
  testTimeLimit: () =>
    checkTestTime({
      body: () => gh('api', `repos/{owner}/{repo}/pulls/${number}`, '--jq', '.body // ""'),
      changedPaths: () => git('diff', '--name-only', '-z', '--no-renames', `${tip}...${head}`).split('\0').filter(Boolean),
      limitAt: (where) => textAt(where === 'head' ? head : tip),
      answer: () => testTimeFromMonitor(monitorUrl()),
      closedPulls: () => JSON.parse(gh('api', 'repos/{owner}/{repo}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100', '--jq', '[.[] | {number, title, merged_at, body}]')),
      whatGrew: grew,
    }),
  head: () => head,
  testedBase,
  tip: () => tip,
  gained: (base, h, t) => gainedPaths(root, base, h, t),
  inMergedTree: (work) => inMergedTree({ repo: root, dir, head, tip, prepare, work }),
  run,
});

console.log(result.message);
process.exit(result.exit ?? (result.pass ? 0 : result.noRun ? 2 : 1));
