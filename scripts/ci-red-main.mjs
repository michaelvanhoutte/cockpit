#!/usr/bin/env node
//
// The last job of a red run of CI on `main` (.github/workflows/ci.yml, `Red run
// summary`): writes into the job summary every pull request merged since the
// last green run, and what failed. The rules are in scripts/lib/red-main.mjs;
// this reads GitHub and the run's own records, and writes the page.
//
// Usage, on a runner after `actions/download-artifact` has fetched the merged
// `test-selection-record` and `e2e-selection-record` into RED_MAIN_RECORDS
// (default `selection-records`, one folder per artifact, a missing one being
// normal):
//   node scripts/ci-red-main.mjs [<run id>]
// with GH_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID (or the run id as an
// argument, to read an earlier run without changing it) and GITHUB_STEP_SUMMARY
// (without it the page goes to stdout).
//
// **Never fails, and never changes the run's result.** Whatever cannot be read
// is said in the page and the exit code is 0.
//

import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { gh } from './lib/gh.mjs';
import { failedJobs, lastGreenRun, mergesSince, namedTests, renderRedMain } from './lib/red-main.mjs';

const repo = process.env.GITHUB_REPOSITORY ?? '{owner}/{repo}';
const recordsDir = process.env.RED_MAIN_RECORDS ?? 'selection-records';
const runId = process.argv[2] ?? process.env.GITHUB_RUN_ID;

/** The runs of CI looked through for a green one, a hundred to a page. */
const PAGES = 3;
/** The most commits looked up for a pull request, each one request. */
const MOST_COMMITS = 100;

const api = (path) => JSON.parse(gh(['api', path]));

/** Each record under `recordsDir/<artifact>/record.json`; one that cannot be read is left out. */
function readRecords() {
  if (!existsSync(recordsDir)) return [];
  return readdirSync(recordsDir).flatMap((name) => {
    try {
      return [JSON.parse(readFileSync(join(recordsDir, name, 'record.json'), 'utf8'))];
    } catch {
      return [];
    }
  });
}

/** The merges between the last green run and this one, or why they could not be listed. */
function mergesBetween(green, run) {
  try {
    const compare = api(`repos/${repo}/compare/${green.head_sha}...${run.head_sha}`);
    const commits = (compare.commits ?? []).map((commit) => ({ sha: commit.sha, message: commit.commit?.message ?? '' }));
    // Unpaged on purpose: a first page holds the oldest commits, and the newest are the likelier cause.
    const total = compare.total_commits ?? commits.length;
    const looked = commits.slice(-MOST_COMMITS);
    for (const commit of looked) {
      try {
        const pulls = api(`repos/${repo}/commits/${commit.sha}/pulls`);
        commit.pulls = pulls.filter((pull) => pull.merged_at).map((pull) => ({ number: pull.number, title: pull.title }));
      } catch {
        commit.pulls = null;
      }
    }
    const note = total > looked.length ? `${total - looked.length} older commits are not listed: only the newest ${looked.length} were read.` : undefined;
    return { merges: mergesSince(looked), mergesNote: note };
  } catch (error) {
    return { merges: null, mergesNote: `The commits between the two runs could not be listed (${error.message.split('\n')[0]}).` };
  }
}

function summary() {
  const run = api(`repos/${repo}/actions/runs/${runId}`);

  let baseline;
  let read = 0;
  try {
    const runs = [];
    for (let page = 1; page <= PAGES; page += 1) {
      const body = api(`repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page=100&page=${page}`);
      const batch = body.workflow_runs ?? [];
      runs.push(...batch);
      if (batch.length < 100 || lastGreenRun(runs, run)) break;
    }
    read = runs.length;
    const green = lastGreenRun(runs, run);
    baseline = green ? { run: green } : { none: true, read };
  } catch (error) {
    baseline = { error: error.message.split('\n')[0] };
  }

  let jobs = [];
  try {
    jobs = failedJobs(api(`repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`).jobs);
  } catch {
    jobs = [];
  }

  const { merges, mergesNote } = 'run' in baseline ? mergesBetween(baseline.run, run) : { merges: null };
  return renderRedMain({ run, baseline, merges, mergesNote, jobs, tests: namedTests(readRecords()) });
}

let page;
try {
  page = summary();
} catch (error) {
  page = `## main is red: what could have broken it\n\nThe run could not be read (${error.message.split('\n')[0]}), so nothing is named.\n`;
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${page}\n`);
else process.stdout.write(`${page}\n`);
