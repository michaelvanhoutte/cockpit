#!/usr/bin/env node
//
// Sets a test aside ("Tests: an unreliable test keeps turning main red until someone fixes it: set it aside the same
// day, and delete it after two weeks without a fix", issue 2354). Orchestration only: every rule is in
// scripts/lib/set-aside.mjs.
//
//   pnpm test:set-aside <file> "<full name>" --seen "<how it was seen>" [--issue <number>] [--unchecked "<what is no longer checked>"] [--dry-run]
//
// `--seen` is how the test was seen to fail and pass on one commit, or the two days it failed on, because a test that
// fails once is a break until shown otherwise. Without `--issue` a ticket is opened for it; with one, that issue is
// checked to be open and gets a comment. Then the test's line is added to tests/set-aside.jsonl, dated today in
// Belgium. A line that fails the list's rules is refused before anything is filed or written. `--dry-run` prints what
// would be done and touches nothing.
//

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { isoDate } from './lib/belgian-time.mjs';
import { gh } from './lib/gh.mjs';
import { listFile } from './lib/set-aside-list.mjs';
import { LIST_PATH, checkList, renderComment, renderTicket } from './lib/set-aside.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const USAGE = 'Usage: pnpm test:set-aside <file> "<full name>" --seen "<how it was seen to fail and pass>" [--issue <number>] [--unchecked "<what is no longer checked>"] [--dry-run]';

function stop(message) {
  console.error(message);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { seen: { type: 'string' }, issue: { type: 'string' }, unchecked: { type: 'string' }, 'dry-run': { type: 'boolean' } },
});
const [rawFile, name, ...extra] = positionals;
if (!rawFile || !name || extra.length > 0) stop(USAGE);
const seen = values.seen?.trim();
if (!seen) stop(`--seen is required: say how the test was seen to fail and pass on one commit, or the two days it failed on. A test that fails once is a break until shown otherwise.\n${USAGE}`);
let issue = null;
if (values.issue !== undefined) {
  if (!/^[1-9]\d*$/.test(values.issue)) stop(`--issue is the number of an open issue, not "${values.issue}".`);
  issue = Number(values.issue);
}

const file = rawFile.replace(/\\/g, '/').replace(/^\.\//, '');
const today = isoDate(Date.now());
const dryRun = values['dry-run'] === true;
const listPath = listFile(repoRoot);
const current = existsSync(listPath) ? readFileSync(listPath, 'utf8') : '';
const read = (path) => (existsSync(join(repoRoot, path)) ? readFileSync(join(repoRoot, path), 'utf8') : null);
const lineFor = (number) => JSON.stringify({ file, name, issue: number, since: today });

// The line is checked with a stand-in ticket number, since a new ticket has none yet; the real one goes in below.
const problems = checkList(`${current}${current === '' || current.endsWith('\n') ? '' : '\n'}${lineFor(issue ?? 1)}\n`, read);
if (problems.length > 0) stop(`Not set aside: ${problems.join('\n')}`);

const ticket = { file, name, seen, unchecked: values.unchecked?.trim() || undefined, today };
const repoCall = (args, options) => gh(args, { cwd: repoRoot, ...options });

if (issue !== null) {
  if (dryRun) {
    console.log(`Would check that issue ${issue} is open and comment on it:\n\n${renderComment(ticket)}`);
  } else {
    const { state } = JSON.parse(repoCall(['api', `repos/{owner}/{repo}/issues/${issue}`]));
    if (state !== 'open') stop(`Issue ${issue} is ${state}: set the test aside under an open issue, or leave out --issue to open one.`);
    repoCall(['api', '-X', 'POST', `repos/{owner}/{repo}/issues/${issue}/comments`, '--input', '-'], { input: JSON.stringify({ body: renderComment(ticket) }) });
    console.log(`Commented on issue ${issue}.`);
  }
} else {
  const { title, body } = renderTicket(ticket);
  if (dryRun) {
    console.log(`Would open an issue titled "${title}":\n\n${body}`);
    issue = 0;
  } else {
    issue = JSON.parse(repoCall(['api', '-X', 'POST', 'repos/{owner}/{repo}/issues', '--input', '-'], { input: JSON.stringify({ title, body }) })).number;
    console.log(`Opened issue ${issue}.`);
  }
}

const line = lineFor(issue === 0 ? '<the new issue>' : issue);
if (dryRun) {
  console.log(`\nWould add to ${LIST_PATH}:\n${line}`);
} else {
  // A list that stops short of a line break gets one first, so the new line is its own.
  appendFileSync(listPath, `${current === '' || current.endsWith('\n') ? '' : '\n'}${line}\n`);
  console.log(`Added to ${LIST_PATH}: ${line}\nCommit it with the test's own change, and say in the pull request why it was set aside.`);
}
