#!/usr/bin/env node
//
// The fan-in job's own step (.github/workflows/ci.yml, the job named `Test`
// that `needs` the four runners): merges the runners' records into the one
// record the selection report, the cycle-time report and Test Explorer read,
// writes it and its step summary, and answers for the runners, so the required
// check passes only where they did. Everything that decides anything is in
// scripts/lib/test-record.mjs and scripts/lib/test-verdict.mjs; this reads the
// records and the runner results and sets the exit code.
//
// Usage, on a runner after `actions/download-artifact` has fetched
// `test-selection-record-*` into TEST_RUNNER_RECORDS (default `test-runner-records`):
//   node scripts/ci-test-fan-in.mjs
// with GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID to read the runners' own
// results, and TEST_RUNNERS_RESULT (`needs.test-runner.result`), the matrix's own
// verdict, which is what answers where those cannot be read.
//
// The merged record goes to test-record/record.json, uploaded under the name it
// has always had. Writing it can only add: a record that cannot be written is a
// warning, and the exit code is the runners' verdict alone.
//

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { mergeTestRecords, renderSlowTests, renderSummary } from './lib/test-record.mjs';
import { runnerReads, runnerResults, testVerdict, unsettledRunners } from './lib/test-verdict.mjs';

const recordsDir = process.env.TEST_RUNNER_RECORDS ?? 'test-runner-records';
const outDir = process.env.TEST_RECORD_DIR ?? 'test-record';

/** Each runner's own record under `recordsDir/<artefact name>/record.json`; one that cannot be read is left out, which the merge reports as that runner's. */
function readRecords() {
  if (!existsSync(recordsDir)) return [];
  return readdirSync(recordsDir).flatMap((name) => {
    try {
      return [JSON.parse(readFileSync(join(recordsDir, name, 'record.json'), 'utf8'))];
    } catch (error) {
      console.log(`::warning::${name} could not be read (${error.message}).`);
      return [];
    }
  });
}

/** A completed matrix's jobs can lag in the API, so a runner that reads missing or unfinished is read for again, a few seconds apart, before the verdict leans on the matrix's. */
const REREADS = 2;
const REREAD_AFTER_MS = 5000;

/** The runners' own results off the run's jobs, or `null` where the API could not be read, which the matrix's verdict then answers for. */
async function readResults() {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_API_URL: api = 'https://api.github.com' } = process.env;
  if (!token || !repo || !run) {
    const missing = [!token && 'GITHUB_TOKEN', !repo && 'GITHUB_REPOSITORY', !run && 'GITHUB_RUN_ID'].filter(Boolean).join(', ');
    console.log(`::warning::The runners' own results were not read: ${missing} not set; the matrix's verdict stands for them.`);
    return null;
  }
  try {
    const response = await fetch(`${api}/repos/${repo}/actions/runs/${run}/jobs?filter=latest&per_page=100`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return runnerResults((await response.json()).jobs ?? []);
  } catch (error) {
    console.log(`::warning::The runners' own results could not be read (${error.message}); the matrix's verdict stands for them.`);
    return null;
  }
}

function writeMerged() {
  try {
    const merged = mergeTestRecords(readRecords());
    if (!merged) {
      console.log('No runner left a record: a documentation-only diff runs none, so there is nothing to merge.');
      return;
    }
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'record.json'), `${JSON.stringify(merged, null, 2)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${renderSummary(merged)}\n${renderSlowTests(merged.slowTests)}\n`);
    }
    // Each runner already warned of its own slow tests, so the merged list only draws them together on the summary.
  } catch (error) {
    console.log(`::warning::The merged test selection record is missing from this run: ${error.message}`);
  }
}

const aggregate = process.env.TEST_RUNNERS_RESULT || null;
// Only a matrix that did not pass has a failure to name; a passing one needs no second look.
const passed = aggregate === 'success' || aggregate === 'skipped';
let results = await readResults();
for (let reread = 0; results && !passed && reread < REREADS && unsettledRunners(results).length > 0; reread += 1) {
  console.log(`Runner ${unsettledRunners(results).join(', ')} read as missing or unfinished; reading the jobs again in ${REREAD_AFTER_MS / 1000}s.`);
  await new Promise((resolve) => setTimeout(resolve, REREAD_AFTER_MS));
  results = (await readResults()) ?? results;
}
if (results) for (const { index, read } of runnerReads(results)) console.log(`Runner ${index} of the run's jobs: ${read}.`);
console.log(`The matrix's own verdict: ${aggregate ?? 'not given'}.`);
const verdict = testVerdict({ results, aggregate });
writeMerged();

console.log(verdict.ok ? verdict.message : `::error::${verdict.message}`);
if (process.env.GITHUB_STEP_SUMMARY && !verdict.ok) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**${verdict.message}**\n`);
// process.exitCode rather than process.exit(): stdout is a pipe on CI, where a write is asynchronous.
process.exitCode = verdict.ok ? 0 : 1;
