#!/usr/bin/env node
//
// The I/O around scripts/lib/deployable.mjs, which holds every rule: reads
// GitHub and git, and says whether a commit may go on an environment. It
// changes nothing, so it can be run by hand:
//
//   node scripts/deployable.mjs staging|production [--or-leave-it]
//
// with WANTED_SHA (blank for the environment's default), CI_RUN_ID (the run of
// CI a deploy was started by, optional) and gh signed in. It needs `origin/main`
// with its history. On a runner it writes `deploy` and `sha` as outputs, and the
// answer to the run's summary.
//
// Exit 0: deploy. Exit 1: refused, or could not be read. With --or-leave-it a
// refusal exits 0 too, for a deploy nobody asked for by hand, where a commit
// that failed CI is an ordinary answer; a failed read still exits 1.
//

import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

import { decideDeploy, describeRunning } from './lib/deployable.mjs';
import { gh } from './lib/gh.mjs';

const environment = process.argv[2];
if (environment !== 'staging' && environment !== 'production') {
  console.error('Usage: node scripts/deployable.mjs staging|production [--or-leave-it]');
  process.exit(1);
}
const orLeaveIt = process.argv.includes('--or-leave-it');
const repo = process.env.GITHUB_REPOSITORY ?? '{owner}/{repo}';

const api = (path) => JSON.parse(gh(['api', `repos/${repo}/${path}`]));

/** Runs git; `no` is the exit code that is an answer rather than a failure. Returns stdout, or `null` for `no`. */
function git(args, no) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status === 0) return result.stdout.trim();
  if (result.status === no) return null;
  throw new Error(`git ${args[0]} failed: ${(result.stderr ?? '').trim() || `exit ${result.status}`}`);
}

const isAncestor = (sha, of) => git(['merge-base', '--is-ancestor', sha, of], 1) !== null;

const ciRuns = (query) => api(`actions/workflows/ci.yml/runs?branch=main&event=push&${query}`).workflow_runs;
const newest = (runs) => runs.reduce((best, run) => (best === null || run.run_number > best.run_number ? run : best), null);

const withStates = (deployment) => ({
  sha: deployment.sha,
  states: api(`deployments/${deployment.id}/statuses?per_page=100`).map((status) => status.state),
});
const deployments = (query) => api(`deployments?${query}`);

const io = {
  commit: (given) => git(['rev-parse', '--verify', '--quiet', `${given}^{commit}`], 1),
  onMain: (sha) => isAncestor(sha, 'origin/main'),
  ciRun: (sha) => {
    // The run that started this deploy is read by its id: the list can lag behind a run that has just finished.
    if (process.env.CI_RUN_ID) {
      const run = api(`actions/runs/${process.env.CI_RUN_ID}`);
      if (run.head_sha === sha) return run;
    }
    return newest(ciRuns(`head_sha=${sha}&per_page=100`));
  },
  // Unfiltered: GitHub's list of successful runs was seen 20 minutes behind this one.
  recentRuns: () => ciRuns('per_page=100'),
  lastDeployment: (name) => {
    const last = deployments(`environment=${name}&per_page=30`).reduce((best, each) => (best === null || each.id > best.id ? each : best), null);
    return last && withStates(last);
  },
  deploymentsOf: (name, sha) => deployments(`environment=${name}&sha=${sha}&per_page=100`).map(withStates),
  isOlder: (sha, than) => sha !== than && isAncestor(sha, than),
};

const answer = decideDeploy({ environment, wanted: process.env.WANTED_SHA ?? '' }, io);

const lines = [answer.reason];
if (!answer.deploy) {
  let running;
  try {
    running = describeRunning(io.lastDeployment(environment));
  } catch {
    running = 'what it runs could not be read';
  }
  lines.push(`${environment === 'staging' ? 'Staging' : 'Production'} was left as it was: ${running}.`);
}

const failed = !answer.deploy && (answer.unread || !orLeaveIt);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${answer.deploy ? 'Deploying' : 'Not deployed'} to ${environment}\n\n${lines.join('\n\n')}\n`);
}
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${answer.deploy}\nsha=${answer.sha ?? ''}\n`);
console.log(`${failed && process.env.GITHUB_ACTIONS ? '::error::' : ''}${lines.join(' ')}`);
process.exit(failed ? 1 : 0);
