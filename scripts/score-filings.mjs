//
// The I/O around scripts/lib/score-filings.mjs, for `pnpm filings:score`.
// Everything that decides anything is in the module, which node --test covers
// in the Scripts step; this asks, prints, writes the report and sets an exit
// code.
//
// Usage:
//   pnpm filings:score --user tenant-anna
//   pnpm filings:score --user tenant-anna --count 250
//
// Run it against the local Worker (`pnpm dev`) holding a restored production
// backup (`pnpm backup:export`, `pnpm backup:restore`). It replays the filing
// suggestion this checkout holds on the account's last N first filings out of
// the Inbox (100 by default, at most 500), each as of the moment it was filed,
// and scores the answers against where each note sits now. It writes nothing to
// the account, and the Worker refuses staging and production. It spends the
// model once a note on the key the local Worker holds, so 100 notes is about
// sixty cents.
//
// The report is printed and kept in filing-score-reports/ (gitignored: it holds
// note texts), one file a run, named by the time and the commit scored.
//

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { addressOf } from './lib/backup.mjs';
import { readConfig, resolveSubdomain, resolveToken } from './lib/operator-config.mjs';
import { isLinkedWorktree, portsFor } from './lib/ports.mjs';
import { buildReport, nextReportName, readArguments, readRefusal, REPORT_FOLDER, scoreRun } from './lib/score-filings.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Ten model calls one after another can take many minutes, and the answer starts only when all are done. */
const REQUEST_TIMEOUT_MS = 20 * 60 * 1000;

let args;
try {
  args = readArguments(process.argv.slice(2));
} catch (error) {
  console.error(`${error.message}

  pnpm filings:score --user <account> [--count <notes>]`);
  process.exit(2);
}

let secret;
let base;
try {
  const config = readConfig(root);
  secret = resolveToken('local', { config, env: process.env });
  const local = portsFor(root, { linked: isLinkedWorktree(root), env: process.env });
  base = addressOf('local', { subdomain: resolveSubdomain({ config, env: process.env }), apiPort: local.devApi });
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

console.log(`Scoring the last ${args.count} first filings of ${args.user} against the local Worker at ${base}.`);

let run;
try {
  run = await scoreRun({ ask, user: args.user, count: args.count, say: (line) => console.log(line) });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

if (run.found === 0) {
  console.log(`${args.user} has no first filings to score. No model call was made.`);
  process.exit(0);
}

const commit = commitScored();
const now = new Date();
const report = buildReport({ user: args.user, commit, when: now.toISOString(), run });
console.log(`\n${report}`);

const folder = join(root, REPORT_FOLDER);
mkdirSync(folder, { recursive: true });
const name = nextReportName({ existing: readdirSync(folder), commit, now });
// `wx`: a file that appeared since the listing is never written over.
writeFileSync(join(folder, name), report, { flag: 'wx' });
console.log(`Kept in ${join(REPORT_FOLDER, name)}`);
if (run.stoppedBecause !== null) process.exit(1);

/**
 * One request, with no limit on how long the answer takes beyond ours: `fetch`
 * gives up after five minutes without response headers, and a replay's headers
 * come only once every note in it is done.
 */
function send(url, { method, headers, body }) {
  return new Promise((resolveAnswer, rejectAnswer) => {
    const request = (url.startsWith('https:') ? https : http).request(url, { method, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolveAnswer({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      response.on('error', (error) => rejectAnswer(gaveUp ? timedOut : error));
    });
    // The timeout may land before or after the headers, so it is rejected by name from either path.
    const timedOut = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    let gaveUp = false;
    request.setTimeout(REQUEST_TIMEOUT_MS, () => {
      gaveUp = true;
      request.destroy(timedOut);
    });
    request.on('error', (error) => rejectAnswer(gaveUp ? timedOut : error));
    request.end(body);
  });
}

/** One call to a scoring route, or the reason it did not happen. */
async function ask(method, path, body) {
  let answer;
  try {
    answer = await send(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${secret}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError') {
      throw new Error('a request took longer than 20 minutes and was given up on; the Worker may still be working through it, so wait for it to finish before running again');
    }
    answer = { status: 0, body: '' };
  }
  if (answer.status !== 200) throw new Error(readRefusal(answer));
  try {
    return JSON.parse(answer.body);
  } catch {
    throw new Error(`${base}${path} answered 200 with something that is not JSON - is another server on that port?`);
  }
}

/** The commit the checkout is on, marked where it holds changes the commit does not. */
function commitScored() {
  const git = (...gitArgs) => execFileSync('git', gitArgs, { cwd: root, encoding: 'utf8' }).trim();
  try {
    return `${git('rev-parse', '--short=8', 'HEAD')}${git('status', '--porcelain') === '' ? '' : '-uncommitted'}`;
  } catch {
    return 'no-commit';
  }
}
