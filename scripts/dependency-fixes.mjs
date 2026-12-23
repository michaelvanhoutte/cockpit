#!/usr/bin/env node
//
// The nightly dependency fixes (.github/workflows/dependency-fixes.yml; "Open
// one pull request a night with every fix that can be applied, and list the
// rest", issue 2420): reads the open security alerts, works out the lowest
// fixing version of each package that is a small step and old enough, forces
// those into the lockfile without installing anything, and opens one pull
// request with the result. What cannot be applied is kept in one issue. The
// rules are in scripts/lib/dependency-fixes.mjs, the order of a night in
// scripts/lib/dependency-night.mjs; this reaches GitHub, the npm registry, git
// and pnpm. Where CI is red it finds the packages at fault ("Find the package
// that breaks CI, leave it out and list it", issue 2421; the search is
// scripts/lib/dependency-search.mjs). Where it is green, it merges the pull request itself ("Merge
// the green pull request, then switch off Dependabot's own", issue 2422; the rules are
// scripts/lib/dependency-merge.mjs and the order scripts/lib/dependency-night.mjs), as the App,
// so that CI runs on `main` and staging gets it.
//
// **It never runs package code**: pnpm only resolves (`--lockfile-only
// --ignore-scripts`), and nothing is installed. The workflow does not use
// ./.github/actions/setup for that reason.
//
// Usage, from the repository root:
//   node scripts/dependency-fixes.mjs --dry-run   read the live alerts and the registry, resolve in a temporary copy, print the plan; writes nothing to GitHub or here
//   node scripts/dependency-fixes.mjs             a real night: GITHUB_TOKEN reads alerts and CI, runs the failed part again and writes the issue; APP_ID and APP_KEY make the App's token, new as it nears its hour, that opens the pull requests
//   node scripts/dependency-fixes.mjs --failed    the issue says the night failed (the workflow's last step, `if: failure()`)
//   node scripts/dependency-fixes.mjs --check-setup   says what to set up where the App's id or key is missing
//
// Options: --dir <path> (the checkout, default the working directory), --repo <owner/name>.
//

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { readAlerts } from './lib/dependency-alerts.mjs';
import { tokenSource } from './lib/dependency-app.mjs';
import { mainState, pickRun, waitForAnswer, waitForMergeChecks } from './lib/dependency-ci.mjs';
import { git, publishBranch } from './lib/dependency-git.mjs';
import { isOurMerge, viewOf } from './lib/dependency-merge.mjs';
import { logText, onActions, renderOutcome, secretsOf, withoutSecrets } from './lib/dependency-log.mjs';
import { BRANCH_PREFIX, ISSUE_LABEL, ISSUE_TITLE, NightError, TRIAL_BRANCH, failedStep, isOwn, isOwnPull, isTrialPull, runLink, setupProblem } from './lib/dependency-issue.mjs';
import { reportFailure, runNight } from './lib/dependency-night.mjs';
import { resolveIn } from './lib/dependency-resolve.mjs';

const API = 'https://api.github.com';
/** Three days, in the minutes pnpm's own age check counts in. */
const MINIMUM_RELEASE_AGE_MINUTES = 3 * 24 * 60;
/** The longest one round of CI is waited for. A normal run takes about 12 minutes; a round past this is no answer, so one that never ends costs the night 25 minutes and no more. */
const ROUND_LIMIT_MS = 25 * 60_000;
const POLL_MS = 30_000;
/** The longest the checks beside CI are waited for, once CI is green. They take about a minute and start with it. */
const MERGE_CHECKS_LIMIT_MS = 5 * 60_000;

export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const value = () => argv[(i += 1)];
    if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--failed') args.failed = true;
    else if (argv[i] === '--check-setup') args.checkSetup = true;
    else if (argv[i] === '--dir') args.dir = value();
    else if (argv[i] === '--repo') args.repo = value();
    else args.unknown ??= argv[i];
  }
  return args;
}

function tokenFromEnvironment() {
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (token) return token;
  // Locally, whoever is signed in to `gh` reads the alerts.
  const result = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

async function call(token, method, path, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'cockpit-dependency-fixes', authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  // The status and the address only: a response body can hold anything, and this ends up in a public log.
  if (!response.ok) throw Object.assign(new Error(`GitHub answered ${response.status} for ${method} ${path}`), { status: response.status });
  return response.status === 204 ? null : response.json();
}

/** What the registry says of a package: each version's dependencies and its release dates, and nothing of the readme. */
function registryReader() {
  return async (name) => {
    const response = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2F')}`, { headers: { accept: 'application/json', 'user-agent': 'cockpit-dependency-fixes' } });
    if (!response.ok) throw new Error(`the npm registry answered ${response.status} for ${name}`);
    const full = await response.json();
    const versions = {};
    for (const [version, entry] of Object.entries(full.versions ?? {})) {
      versions[version] = { dependencies: entry.dependencies, optionalDependencies: entry.optionalDependencies, peerDependencies: entry.peerDependencies };
    }
    return { versions, time: full.time ?? {} };
  };
}

/** Every `package.json` of the workspace, the lockfile, the settings and the patches, copied for a resolve that must change nothing here. */
function copyWorkspace(from, to) {
  const skip = new Set(['node_modules', '.git', '.claude', 'poc', 'dist', '.wrangler']);
  const walk = (dir, depth) => {
    for (const entry of readdirSync(join(from, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skip.has(entry.name) && depth < 4) walk(path, depth + 1);
      } else if (entry.name === 'package.json') {
        mkdirSync(join(to, dir), { recursive: true });
        cpSync(join(from, path), join(to, path));
      }
    }
  };
  walk('', 0);
  for (const each of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc']) if (existsSync(join(from, each))) cpSync(join(from, each), join(to, each));
  if (existsSync(join(from, 'patches'))) cpSync(join(from, 'patches'), join(to, 'patches'), { recursive: true });
}

function pnpm(dir) {
  const flags = ['install', '--lockfile-only', '--ignore-scripts', '--no-frozen-lockfile', '--reporter=silent'];
  const options = { cwd: dir, encoding: 'utf8', env: { ...withoutSecrets(process.env), CI: 'true' }, maxBuffer: 64 * 1024 * 1024 };
  // On Windows pnpm is a .cmd file, which only a shell starts; the arguments are fixed text, so one command line is safe.
  const result = process.platform === 'win32' ? spawnSync(`pnpm ${flags.join(' ')}`, { ...options, shell: true }) : spawnSync('pnpm', flags, options);
  if (result.status !== 0) throw new Error(`pnpm could not resolve the set: ${(result.stderr || result.stdout || `exit ${result.status}`).trim().split('\n').slice(0, 6).join(' | ')}`);
}

/** What reading needs and a dry run may do: the newest finished run of CI on `main`, and the stuck issue. The workflow's own token is enough. */
function githubReaders({ repo, token }) {
  return {
    async mainIsRed() {
      const answer = await call(token, 'GET', `/repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page=20`);
      const state = mainState(answer.workflow_runs ?? []);
      return { red: state.red, ...(state.run?.id ? { runUrl: runLink(repo, state.run.id) } : {}) };
    },
    async findIssue() {
      const rows = await call(token, 'GET', `/repos/${repo}/issues?labels=${ISSUE_LABEL}&state=all&per_page=100`);
      const own = rows.filter((row) => !row.pull_request && isOwn(row)).sort((a, b) => b.number - a.number);
      return own[0] ? { number: own[0].number, state: own[0].state, body: own[0].body ?? '' } : null;
    },
  };
}

/** The workflow token reads CI's runs and jobs and runs the failed part again: `actions: write`, which GitHub lists for these three endpoints. */
function ciPorts({ repo, token, timing }) {
  const io = {
    async runs(sha) {
      return (await call(token, 'GET', `/repos/${repo}/actions/runs?head_sha=${sha}&per_page=30`)).workflow_runs ?? [];
    },
    async jobs(runId) {
      const jobs = [];
      for (let page = 1; page <= 5; page += 1) {
        const answer = await call(token, 'GET', `/repos/${repo}/actions/runs/${runId}/jobs?per_page=100&page=${page}`);
        jobs.push(...(answer.jobs ?? []));
        if (jobs.length >= (answer.total_count ?? 0)) break;
      }
      return jobs;
    },
    sleep: timing?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: timing?.now ?? (() => Date.now()),
  };
  return {
    async wait({ sha, after, branch }) {
      const result = await waitForAnswer({ io, sha, repo, branch, after, limitMs: timing?.limitMs ?? ROUND_LIMIT_MS, pollMs: timing?.pollMs ?? POLL_MS });
      return result;
    },
    async checks({ sha, branch }) {
      return waitForMergeChecks({ io, sha, repo, branch, limitMs: timing?.limitMs ?? MERGE_CHECKS_LIMIT_MS, pollMs: timing?.pollMs ?? POLL_MS });
    },
    async rerun({ sha, branch }) {
      const run = pickRun(await io.runs(sha), { repo, branch });
      if (!run) throw new Error('no run of CI to run again');
      await call(token, 'POST', `/repos/${repo}/actions/runs/${run.id}/rerun-failed-jobs`);
    },
  };
}

/** How long a branch brought up to date is waited for, and how often it is looked at. GitHub answers 202 and does the merge in the background. */
const UPDATE_WAIT_MS = 2 * 60_000;
const UPDATE_POLL_MS = 5_000;
const THREADS = 'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } } } } }';

/**
 * Every port a real night calls on GitHub, built over `call`. Exported so a test can hold what the night
 * asks for (`missingPorts`) against what this builds.
 */
export function githubPorts({ repo, dir, token, app, today, timing }) {
  // The commit the night starts on: every set is built on it, and the checkout goes back to it.
  let base;
  return {
    ...githubReaders({ repo, token }),
    ci: ciPorts({ repo, token, timing }),
    async openPulls() {
      const pulls = await call(await app(), 'GET', `/repos/${repo}/pulls?state=open&per_page=100`);
      return pulls.filter((pull) => isOwnPull(pull, repo)).map((pull) => ({ number: pull.number, branch: pull.head.ref, trial: isTrialPull(pull) }));
    },
    async closePull(number, note) {
      const key = await app();
      const pull = await call(key, 'GET', `/repos/${repo}/pulls/${number}`);
      await call(key, 'POST', `/repos/${repo}/issues/${number}/comments`, { body: note });
      await call(key, 'PATCH', `/repos/${repo}/pulls/${number}`, { state: 'closed' });
      await call(key, 'DELETE', `/repos/${repo}/git/refs/heads/${pull.head.ref}`);
    },
    async publish({ kind, files, body, draft, existing }) {
      const branch = kind === 'trial' ? TRIAL_BRANCH : `${BRANCH_PREFIX}${today}`;
      const title = kind === 'trial' ? `Trial sets of the security fixes for dependencies, ${today}` : `Security fixes for dependencies, ${today}`;
      const key = await app();
      base ??= git(dir, ['rev-parse', 'HEAD']).trim();
      const sha = publishBranch({ dir, branch, files, message: title, token: key, base });
      if (existing) return { url: `https://github.com/${repo}/pull/${existing}`, number: existing, sha, base };
      const pull = await call(key, 'POST', `/repos/${repo}/pulls`, { title, head: branch, base: 'main', body, draft: Boolean(draft) });
      return { url: pull.html_url, number: pull.number, sha, base, author: pull.user?.login };
    },
    /** The pull request as GitHub shows it now, with where `main` is and whether a conversation is unresolved. Contents and pull requests: read, which the App has. */
    async viewPull(number) {
      const key = await app();
      const pull = await call(key, 'GET', `/repos/${repo}/pulls/${number}`);
      const main = (await call(key, 'GET', `/repos/${repo}/branches/main`)).commit?.sha;
      const [owner, name] = repo.split('/');
      const threads = await call(key, 'POST', '/graphql', { query: THREADS, variables: { owner, name, number } });
      if (threads?.errors?.length) throw new Error('GitHub would not list the conversations');
      const list = threads?.data?.repository?.pullRequest?.reviewThreads;
      if (!list) throw new Error('GitHub gave no conversations');
      return viewOf({ pull, repo, main, unresolved: list.pageInfo?.hasNextPage || list.nodes.some((node) => !node.isResolved) });
    },
    /**
     * Merges `main` into the branch (GitHub: "merging HEAD from the base branch into the pull request branch"), only
     * if the branch is still at `expected` (`expected_head_sha`; 422 otherwise, as for a conflict). GitHub answers 202
     * and does it in the background, so the branch is looked at until its head changes. Gives the new commit only
     * if it is a merge of exactly the commit the night made and the `main` it saw; anything else is not ours.
     */
    async updateBranch({ number, expected, main }) {
      const key = await app();
      try {
        await call(key, 'PUT', `/repos/${repo}/pulls/${number}/update-branch`, { expected_head_sha: expected });
      } catch (error) {
        if (error?.status === 422) return {};
        throw error;
      }
      const sleep = timing?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
      const now = timing?.now ?? (() => Date.now());
      const began = now();
      for (;;) {
        const head = (await call(key, 'GET', `/repos/${repo}/pulls/${number}`)).head?.sha;
        if (head && head !== expected) {
          const commit = await call(key, 'GET', `/repos/${repo}/commits/${head}`);
          return isOurMerge({ parents: (commit.parents ?? []).map((parent) => parent.sha) }, { ours: expected, main }) ? { sha: head } : {};
        }
        if (now() - began >= (timing?.updateWaitMs ?? UPDATE_WAIT_MS)) return {};
        await sleep(timing?.updatePollMs ?? UPDATE_POLL_MS);
      }
    },
    /** Squash, and only the commit CI passed: `sha` makes GitHub answer 409 where the head is another. Contents: write. */
    async merge({ number, sha, method }) {
      const key = await app();
      try {
        await call(key, 'PUT', `/repos/${repo}/pulls/${number}/merge`, { sha, merge_method: method });
        return { merged: true };
      } catch (error) {
        return { merged: false, status: error?.status };
      }
    },
    async markReady(number) {
      const key = await app();
      const pull = await call(key, 'GET', `/repos/${repo}/pulls/${number}`);
      const answer = await call(key, 'POST', '/graphql', { query: 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { clientMutationId } }', variables: { id: pull.node_id } });
      if (answer?.errors?.length) throw new Error('GitHub would not mark the pull request ready');
    },
    async writeIssue(action) {
      if (action.kind === 'create') {
        await call(token, 'POST', `/repos/${repo}/labels`, { name: ISSUE_LABEL, color: 'd73a4a', description: 'Kept by the nightly dependency fixes job' }).catch((error) => {
          if (!String(error.message).includes('422')) throw error;
        });
        await call(token, 'POST', `/repos/${repo}/issues`, { title: action.title ?? ISSUE_TITLE, body: action.body, labels: [ISSUE_LABEL] });
      } else if (action.kind === 'edit') {
        await call(token, 'PATCH', `/repos/${repo}/issues/${action.number}`, { body: action.body, ...(action.reopen ? { state: 'open' } : {}) });
      } else if (action.kind === 'close') {
        await call(token, 'PATCH', `/repos/${repo}/issues/${action.number}`, { body: action.body, state: 'closed', state_reason: 'completed' });
      }
    },
  };
}

export async function main(argv) {
  const args = parseArgs(argv);
  if (args.unknown) {
    process.stderr.write(`unknown argument: ${args.unknown}\n`);
    return 2;
  }
  if (args.checkSetup) {
    const problem = setupProblem({ appId: process.env.APP_ID, appKey: process.env.APP_KEY });
    if (problem) process.stderr.write(`::error title=Dependency fixes are not set up::${problem}\n`);
    return problem ? 1 : 0;
  }
  const repo = args.repo ?? process.env.GITHUB_REPOSITORY ?? 'michaelvanhoutte/cockpit';
  const token = tokenFromEnvironment();
  if (!token) {
    process.stderr.write('No token: set GITHUB_TOKEN, or sign in to gh.\n');
    return 2;
  }
  const today = new Date().toISOString().slice(0, 10);
  const source = args.dir ?? process.cwd();

  if (args.failed) {
    const server = process.env.GITHUB_SERVER_URL ?? 'https://github.com';
    const runUrl = process.env.GITHUB_RUN_ID ? `${server}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}` : undefined;
    // The issue is public: it gets which step failed from a fixed list, never the error's own text.
    const recorded = process.env.DEPENDENCY_FIXES_ERROR_FILE && existsSync(process.env.DEPENDENCY_FIXES_ERROR_FILE) ? readFileSync(process.env.DEPENDENCY_FIXES_ERROR_FILE, 'utf8') : undefined;
    const step = failedStep({ recorded, setup: process.env.SETUP_OUTCOME });
    await reportFailure({ github: githubPorts({ repo, dir: source, token, app: async () => token, today }), failed: { step, runUrl } });
    return 0;
  }

  const dryRun = Boolean(args.dryRun);
  // The App's key stays in this process: taken out of the environment at once, so no child process can inherit it (withoutSecrets is the second lock).
  const appId = process.env.APP_ID;
  const appKey = process.env.APP_KEY;
  delete process.env.APP_KEY;
  if (!dryRun && (!appId || !appKey)) {
    process.stderr.write('A real night needs APP_ID and APP_KEY, the GitHub App that opens the pull request. Use --dry-run to read and plan only.\n');
    return 2;
  }
  // A dry run resolves in a copy, so nothing here changes.
  const quiet = onActions();
  const appTokens = dryRun
    ? null
    : tokenSource({
        appId,
        key: appKey,
        repo,
        now: () => Date.now(),
        // GitHub masks a secret it knows; the App's token is made here, so it is told.
        onToken: (made) => {
          if (quiet) process.stdout.write(`::add-mask::${made}\n`);
        },
      });
  const work = dryRun ? mkdtempSync(join(tmpdir(), 'dependency-fixes-')) : source;
  try {
    if (dryRun) copyWorkspace(source, work);
    const readRegistry = registryReader();
    const outcome = await runNight({
      date: today,
      repo,
      log: (line) => process.stderr.write(`${line}\n`),
      quiet,
      ports: {
        ...(dryRun ? githubReaders({ repo, token }) : {}),
        readAlerts: () => readAlerts({ repo, token }),
        readWorkspace: async () => ({ lockfile: readFileSync(join(work, 'pnpm-lock.yaml'), 'utf8'), workspace: readFileSync(join(work, 'pnpm-workspace.yaml'), 'utf8') }),
        registry: readRegistry,
        resolve: async (plan) => resolveIn(work, plan, { run: pnpm, minimumReleaseAgeMinutes: MINIMUM_RELEASE_AGE_MINUTES }),
        now: () => Date.now(),
        ...(dryRun ? {} : { github: githubPorts({ repo, dir: work, token, app: () => appTokens.get(), today }) }),
      },
    });
    process.stdout.write(renderOutcome(outcome, { dryRun, quiet }));
    return 0;
  } catch (error) {
    // The detail stays in the run log, where the App's token is masked and taken out here as well; only the step goes in the file the issue is written from.
    process.stderr.write(`The night failed: ${logText(error, { quiet, secrets: [...secretsOf(token), ...(appTokens?.minted ?? []).flatMap(secretsOf), ...(appKey ? [appKey] : [])] })}\n`);
    if (process.env.DEPENDENCY_FIXES_ERROR_FILE) writeFileSync(process.env.DEPENDENCY_FIXES_ERROR_FILE, error instanceof NightError ? error.step : 'other');
    return 1;
  } finally {
    if (dryRun) rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
