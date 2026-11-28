#!/usr/bin/env node
//
// The I/O around scripts/lib/ci-wait.mjs, which holds every decision. A session
// runs this in the background after each push: it waits for the head commit's
// checks, marks `ci-start` and `ci-end <conclusion>` on the session record, and
// writes the record back to the pull request body itself.
//
// Usage: node scripts/ci-wait.mjs <pull request number> [--no-record]
//
// Exit 0: every check passed. Exit 1: a check failed, or the pull request is
// conflicted (GitHub runs no checks on one; nothing is marked). Exit 2: the wait
// or the body write could not be done - the cause is printed, and where ci-end
// was marked the local record keeps it for `node scripts/pull-request.mjs
// <number> body`. `--no-record` marks nothing and writes no body, for a branch
// that records nothing (a rules branch). Run it from inside the repository.
//

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { POLL_MS, waitForChecks } from './lib/ci-wait.mjs';
import { gh, readPull, writeRecordToBody } from './lib/gh.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [number, ...flags] = process.argv.slice(2);
if (!/^\d+$/.test(number ?? '') || flags.some((flag) => flag !== '--no-record')) {
  console.error('Usage: node scripts/ci-wait.mjs <pull request number> [--no-record]');
  process.exit(2);
}

const interval = Number(process.env.CI_WAIT_INTERVAL_MS) || POLL_MS;

const io = {
  readPull: async () => readPull(number),
  checkRuns: async (sha) =>
    gh(['api', '--paginate', `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, '--jq', '.check_runs[] | {name, status, conclusion}'])
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  mark: async (words) => {
    const result = spawnSync(process.execPath, [join(root, 'scripts/session-record.mjs'), 'mark', ...words], { cwd: process.cwd(), encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`could not mark ${words.join(' ')}: ${(result.stderr ?? '').trim()}`);
  },
  writeBody: async () => writeRecordToBody(number),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms === POLL_MS ? interval : ms)),
  log: (line) => console.log(line),
};

try {
  const { code } = await waitForChecks({ io, record: !flags.includes('--no-record') });
  process.exit(code);
} catch (error) {
  console.error(`Could not wait: ${error?.message ?? error}`);
  process.exit(2);
}
