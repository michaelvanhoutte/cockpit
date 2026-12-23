#!/usr/bin/env node
//
// The I/O around scripts/lib/ci-wait.mjs, which holds every decision. A session
// runs this in the background after each push: it waits for the head commit's
// checks, marks `ci-start` and `ci-end <conclusion>` on the session record, and
// writes the record to the pull request body itself, before the wait and after
// it. Each write starts the `Reviews` check again, so it waits for that one last.
//
// Usage: node scripts/ci-wait.mjs <pull request number> [--no-record]
//
// Exit 0: every check passed. Exit 1: a check failed, or the pull request is
// conflicted (GitHub runs no checks on one; nothing is marked). Exit 2: the wait
// or the body write could not be done, or the checks had not settled after 90 minutes (`CI_WAIT_LIMIT_MS`), or a later push superseded the commit waited on - the cause is printed, and where ci-end
// was marked the local record keeps it for `node scripts/pull-request.mjs
// <number> body`. Exit 3: everything passed and only the engineer's approval is
// left; the last line is the link to it. `--no-record` marks nothing and writes no body, for a branch
// that records nothing (a rules branch). Run it from inside the repository.
//

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LIMIT_MS, POLL_MS, waitForChecks } from './lib/ci-wait.mjs';
import { gh, readPull, writeRecordToBody } from './lib/gh.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [number, ...flags] = process.argv.slice(2);
if (!/^\d+$/.test(number ?? '') || flags.some((flag) => flag !== '--no-record')) {
  console.error('Usage: node scripts/ci-wait.mjs <pull request number> [--no-record]');
  process.exit(2);
}

const limitMs = Number(process.env.CI_WAIT_LIMIT_MS) || LIMIT_MS;
const interval = Number(process.env.CI_WAIT_INTERVAL_MS) || POLL_MS;

const io = {
  readPull: async () => readPull(number, process.cwd()),
  checkRuns: async (sha) =>
    gh(['api', '--paginate', `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, '--jq', '.check_runs[] | {id, suite: .check_suite.id, name, status, conclusion, startedAt: .started_at, url: .html_url}'])
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  mark: async (words) => {
    const result = spawnSync(process.execPath, [join(root, 'scripts/session-record.mjs'), 'mark', ...words], { cwd: process.cwd(), encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`could not mark ${words.join(' ')}: ${(result.stderr ?? '').trim()}`);
  },
  writeBody: async () => writeRecordToBody(number, process.cwd()),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms === POLL_MS ? interval : ms)),
  now: () => Date.now(),
  log: (line) => console.log(line),
};

try {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const branch = (await io.readPull()).head.ref;
  const remote = spawnSync('git', ['ls-remote', 'origin', `refs/heads/${branch}`], { encoding: 'utf8' }).stdout.split(/\s+/)[0];
  if (!head || head !== remote) {
    console.error(`HEAD ${head.slice(0, 7) || '(unreadable)'} is not pushed to the pull request's branch ${branch} (origin has ${remote.slice(0, 7) || 'no such branch'}). Push, then wait.`);
    process.exit(2);
  }
  const { code } = await waitForChecks({ io, record: !flags.includes('--no-record'), sha: head, limitMs });
  process.exit(code);
} catch (error) {
  console.error(`Could not wait: ${error?.message ?? error}`);
  process.exit(2);
}
