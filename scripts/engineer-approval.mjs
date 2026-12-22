#!/usr/bin/env node
//
// The I/O around scripts/lib/engineer-approval.mjs, which holds every decision:
// the `Engineer approval` check of .github/workflows/engineer-approval.yml.
//
// Usage: node scripts/engineer-approval.mjs decide <pull request number>
//        node scripts/engineer-approval.mjs verdict
//
// `decide` judges the commit in `HEAD_SHA`, or the pull request's last one
// without it, and hands its answer to the next job through `GITHUB_OUTPUT`.
// What it cannot read, it asks about. That commit and `origin/main` have to be
// fetched. On a runner this file and the rules are `main`'s, and the pull
// request is only diffed. `verdict` reads `DECIDED`, `ANSWER`, `ASKED` and
// `GITHUB_RUN_ID`, and exits 1 where the change may not merge.
//

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { changedFiles, decide, verdict, wasApproved } from './lib/engineer-approval.mjs';
import { gh, readPull } from './lib/gh.mjs';
import { pathsFromDiff, printable } from './lib/what-changed.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// The branch by its full name: a tag called `origin/main` would win over the short one.
const BASE = 'refs/remotes/origin/main';

const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const ask = (path) => JSON.parse(gh(['api', path], { cwd: root }));
const reviewsOf = (run) => ask(`repos/{owner}/{repo}/actions/runs/${run}/approvals`);
const causeOf = (error) => String(error?.stderr || error?.message || error).replace(/\s+/g, ' ').trim();

/** A file at a commit, `null` where it is not there. */
const at = (commit, path) => (git(['ls-tree', '-z', commit, '--', path]) === '' ? null : git(['show', `${commit}:${path}`]));

/** The runs of this check on the pull request's branch that the engineer approved, newest first, each read only when asked for. */
function* approvedRuns(branch) {
  const { workflow_runs: runs } = ask(`repos/{owner}/{repo}/actions/workflows/engineer-approval.yml/runs?event=pull_request_target&branch=${encodeURIComponent(branch)}&per_page=100`);
  for (const run of runs ?? []) {
    if (!/^[0-9a-f]{40}$/.test(run.head_sha) || !wasApproved(reviewsOf(run.id))) continue;
    yield {
      sha: run.head_sha,
      changes() {
        try {
          git(['fetch', '--no-tags', '--quiet', 'origin', run.head_sha]);
          return changedFiles({ git, base: BASE, head: run.head_sha });
        } catch (error) {
          console.log(printable(`Could not read ${run.head_sha.slice(0, 7)}, which was approved, so it does not count: ${causeOf(error)}`));
          return [];
        }
      },
    };
  }
}

function decideFor(number) {
  const pull = readPull(number, root);
  const head = process.env.HEAD_SHA || pull.head.sha;
  const fork = git(['merge-base', BASE, head]).trim();
  let register;
  return decide({
    draft: pull.draft,
    changes: changedFiles({ git, base: BASE, head }),
    read: (path) => ({ before: at(fork, path), after: at(head, path) }),
    register: () => (register ??= pathsFromDiff(git(['ls-tree', '-r', '-z', '--name-only', fork, '--', 'apps/api/migrations/'])).filter((path) => path.endsWith('.sql')).map((path) => at(fork, path)).join('\n')),
    earlier: () => readableRuns(pull.head.ref),
  });
}

/** The same runs, and none more once GitHub cannot be read: then the engineer is asked again. */
function* readableRuns(branch) {
  try {
    yield* approvedRuns(branch);
  } catch (error) {
    console.log(printable(`Could not read the earlier approvals, so none counts: ${causeOf(error)}`));
  }
}

/** Prints the lines, and puts them on the run's own page, where the engineer reads them before the button. */
function report(level, title, lines) {
  const [first, ...rest] = lines.map(printable);
  console.log(process.env.GITHUB_ACTIONS ? `::${level} title=Engineer approval::${first}` : first);
  for (const line of rest) console.log(`  ${line}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${title}\n\n${first}\n\n${rest.map((line) => `- \`${line.replaceAll('`', '?')}\`\n`).join('')}`);
}

const [command, number, ...extra] = process.argv.slice(2);
if (command === 'decide' && /^\d+$/.test(number ?? '') && extra.length === 0) {
  let decision;
  try {
    decision = decideFor(number);
  } catch (error) {
    decision = { answer: 'ask', lines: [`The change could not be read, so the engineer is asked: ${causeOf(error)}`] };
  }
  const page = process.env.GITHUB_REPOSITORY ? `\n[See the change](https://github.com/${process.env.GITHUB_REPOSITORY}/pull/${number}/files)\n` : '';
  report('notice', `Pull request ${number}`, decision.lines);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, page);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `answer=${decision.answer}\n`);
  else console.log(`Answer: ${decision.answer}`);
} else if (command === 'verdict' && number === undefined) {
  let outcome;
  try {
    outcome = verdict({ decided: process.env.DECIDED, answer: process.env.ANSWER, asked: process.env.ASKED, reviews: () => reviewsOf(process.env.GITHUB_RUN_ID) });
  } catch (error) {
    outcome = { passed: false, line: `Could not read whether the engineer approved: ${causeOf(error)}` };
  }
  report(outcome.passed ? 'notice' : 'error', outcome.passed ? 'May merge' : 'May not merge', [outcome.line]);
  process.exitCode = outcome.passed ? 0 : 1;
} else {
  console.error('Usage: node scripts/engineer-approval.mjs decide <pull request number>\n       node scripts/engineer-approval.mjs verdict');
  process.exitCode = 1;
}
