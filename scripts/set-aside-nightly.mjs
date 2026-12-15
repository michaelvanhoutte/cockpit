#!/usr/bin/env node
//
// The nightly count of the tests set aside (.github/workflows/nightly.yml, the `Set aside` job; "Tests: an unreliable
// test keeps turning main red until someone fixes it...", issue 2354). It runs only the tests on tests/set-aside.jsonl,
// each 20 times, and writes how often each failed, ran and did not run on its ticket: one comment a test, found again
// by a hidden marker and edited each night to add a line for that night. Orchestration only; the counting and the text
// are in scripts/lib/set-aside.mjs.
//
//   node scripts/set-aside-nightly.mjs            run the listed tests and write the counts
//   node scripts/set-aside-nightly.mjs --plan     say how many Vitest tests and browser tests are listed (to $GITHUB_OUTPUT too), run nothing
//   node scripts/set-aside-nightly.mjs --dry-run  run, and print the comments instead of writing them
//
// Vitest: 20 runs of each package holding a listed test, COCKPIT_SET_ASIDE=only and the listed files as arguments; the
// API's on Node and 20 more on Cloudflare's simulation, counted apart.
// Playwright: one run with --repeat-each=20 and the listed spec files, on desktop and phone, counted apart.
//
// A test that fails fails nothing here. The job fails only where nothing could be run or a comment could not be
// written. Comments are written on `main` in GitHub Actions only; anywhere else they are printed.
//

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isoDate } from './lib/belgian-time.mjs';
import { gh } from './lib/gh.mjs';
import { readSetAside } from './lib/set-aside-list.mjs';
import { NIGHTLY_REPEATS, countPlaywrightRun, countVitestRuns, nightlyMarker, nightlyPlan, nightsIn, renderNightly, vitestPlaces, withNight } from './lib/set-aside.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const shell = process.platform === 'win32';
const dryRun = process.argv.includes('--dry-run');
const today = isoDate(Date.now());
const { entries } = readSetAside({ root: repoRoot });
const exists = (path) => existsSync(join(repoRoot, path));
const plan = nightlyPlan(entries, exists);
const vitestCount = [...plan.packages.values()].reduce((sum, listed) => sum + listed.length, 0);

if (process.argv.includes('--plan')) {
  console.log(`Set aside: ${vitestCount} Vitest tests and ${plan.browserTests.length} browser tests are listed.`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `vitest=${vitestCount}\nplaywright=${plan.browserTests.length}\n`);
  process.exit(0);
}
if (entries.length === 0) {
  console.log('Nothing is set aside, so there is nothing to count.');
  process.exit(0);
}

const work = mkdtempSync(join(tmpdir(), 'cockpit-set-aside-'));
const only = { ...process.env, COCKPIT_SET_ASIDE: 'only' };
let couldNotRun = 0;

/** Runs `pnpm exec <args>`, output kept out of the log unless the run wrote no report; returns whether it started at all. */
function pnpm(args, cwd, env) {
  const result = spawnSync('pnpm', ['exec', ...args], { cwd, env, shell, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw result.error;
  return result;
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** The counts of every listed entry, in the order of `entries`: each a list of the places it ran. */
const counts = new Map();

const writing = !dryRun && process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REF === 'refs/heads/main';
if (!writing) console.log(dryRun ? 'A dry run: the comments are printed, not written.' : 'Not on main in GitHub Actions: the comments are printed, not written.');
let couldNotWrite = 0;

/** The comment on `issue` that carries `marker`, or `null`. */
function commentWith(issue, marker) {
  const found = gh(['api', '--paginate', `repos/{owner}/{repo}/issues/${issue}/comments`, '--jq', '.[] | {id, body} | @json'], { cwd: repoRoot });
  return found
    .split('\n')
    .filter((one) => one.trim() !== '')
    .map((one) => JSON.parse(one))
    .find((comment) => comment.body.includes(marker)) ?? null;
}

/** Writes each entry's count on its ticket, or prints it. Called as each group is done, so a night cut short keeps what it counted. */
function write(listed) {
  for (const entry of listed) {
    try {
      const existing = writing ? commentWith(entry.issue, nightlyMarker(entry)) : null;
      const nights = withNight(nightsIn(existing?.body), { date: today, counts: counts.get(entry) });
      const body = renderNightly({ entry, nights, today });
      if (!writing) {
        console.log(`\nIssue ${entry.issue}:\n${body}`);
      } else if (existing) {
        gh(['api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existing.id}`, '--input', '-'], { input: JSON.stringify({ body }), cwd: repoRoot });
        console.log(`Updated the count on issue ${entry.issue}.`);
      } else {
        gh(['api', '-X', 'POST', `repos/{owner}/{repo}/issues/${entry.issue}/comments`, '--input', '-'], { input: JSON.stringify({ body }), cwd: repoRoot });
        console.log(`Wrote the count on issue ${entry.issue}.`);
      }
    } catch (error) {
      couldNotWrite += 1;
      console.log(`::error::The count for ${entry.file}: ${entry.name} could not be written to issue ${entry.issue}: ${error.message}`);
    }
  }
}

for (const [folder, listed] of plan.packages) {
  const files = [...new Set(listed.map((entry) => entry.file.slice(folder.length + 1)))];
  for (const entry of listed) counts.set(entry, []);
  for (const { where, args } of vitestPlaces(folder, exists)) {
    const place = where ? `${folder} on ${where}` : folder;
    const reports = [];
    for (let run = 1; run <= NIGHTLY_REPEATS; run += 1) {
      const out = join(work, `${place.replace(/[^\w.-]+/g, '_')}-${run}.json`);
      const result = pnpm(['vitest', 'run', ...args, ...files, '--reporter=json', `--outputFile=${out}`], join(repoRoot, folder), only);
      const report = readJson(out);
      if (!report && run === 1) console.error(`${place}: the first run wrote no report.\n${`${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n').slice(-30).join('\n')}`);
      reports.push(report);
    }
    if (reports.every((report) => report === null)) {
      couldNotRun += 1;
      console.log(`::warning::${place}: none of ${NIGHTLY_REPEATS} runs wrote a report, so its set-aside tests are counted as not run.`);
    }
    countVitestRuns(listed, reports).forEach((count, index) => counts.get(listed[index]).push({ where, ...count }));
  }
  write(listed);
}

if (plan.browserTests.length > 0) {
  const out = join(work, 'e2e.json');
  const specs = [...new Set(plan.browserTests.map((entry) => entry.file))];
  const result = pnpm(['playwright', 'test', `--repeat-each=${NIGHTLY_REPEATS}`, '--reporter=json', ...specs], repoRoot, { ...only, PLAYWRIGHT_JSON_OUTPUT_NAME: out });
  const report = readJson(out);
  if (!report) {
    couldNotRun += 1;
    console.log(`::warning::The browser tests wrote no report (the stack may not have started), so they are counted as not run.\n${`${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n').slice(-30).join('\n')}`);
  }
  countPlaywrightRun(plan.browserTests, report, ['desktop', 'phone'], NIGHTLY_REPEATS).forEach((count, index) => counts.set(plan.browserTests[index], count));
  write(plan.browserTests);
}
rmSync(work, { recursive: true, force: true });

// process.exitCode rather than process.exit(): stdout is a pipe on CI, where a write is asynchronous.
process.exitCode = couldNotRun + couldNotWrite > 0 ? 1 : 0;
