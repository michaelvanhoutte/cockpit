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
// and pnpm.
//
// **It never runs package code**: pnpm only resolves (`--lockfile-only
// --ignore-scripts`), and nothing is installed. The workflow does not use
// ./.github/actions/setup for that reason.
//
// Usage, from the repository root:
//   node scripts/dependency-fixes.mjs --dry-run   read the live alerts and the registry, resolve in a temporary copy, print the plan; writes nothing to GitHub or here
//   node scripts/dependency-fixes.mjs             a real night: GITHUB_TOKEN reads alerts and writes the issue, APP_TOKEN opens the pull request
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
import { onActions, pushEnvironment, redact, renderOutcome } from './lib/dependency-log.mjs';
import { BRANCH_PREFIX, ISSUE_LABEL, ISSUE_TITLE, NightError, failedStep, isOwn, isOwnPull, setupProblem } from './lib/dependency-issue.mjs';
import { reportFailure, runNight } from './lib/dependency-night.mjs';
import { resolveIn } from './lib/dependency-resolve.mjs';

const API = 'https://api.github.com';
/** Three days, in the minutes pnpm's own age check counts in. */
const MINIMUM_RELEASE_AGE_MINUTES = 3 * 24 * 60;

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
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${method} ${path}`);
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
  const options = { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: 'true' }, maxBuffer: 64 * 1024 * 1024 };
  // On Windows pnpm is a .cmd file, which only a shell starts; the arguments are fixed text, so one command line is safe.
  const result = process.platform === 'win32' ? spawnSync(`pnpm ${flags.join(' ')}`, { ...options, shell: true }) : spawnSync('pnpm', flags, options);
  if (result.status !== 0) throw new Error(`pnpm could not resolve the set: ${(result.stderr || result.stdout || `exit ${result.status}`).trim().split('\n').slice(0, 6).join(' | ')}`);
}

function git(dir, args, { token } = {}) {
  const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: token ? pushEnvironment(process.env, token) : process.env });
  if (result.status !== 0) throw new Error(redact(`git ${args[0]} failed: ${(result.stderr || '').trim()}`, [token]));
  return result.stdout;
}

function githubPorts({ repo, dir, token, appToken, today }) {
  return {
    async openPulls() {
      const pulls = await call(appToken, 'GET', `/repos/${repo}/pulls?state=open&per_page=100`);
      return pulls.filter((pull) => isOwnPull(pull, repo)).map((pull) => ({ number: pull.number, branch: pull.head.ref }));
    },
    async closePull(number, note) {
      const pull = await call(appToken, 'GET', `/repos/${repo}/pulls/${number}`);
      await call(appToken, 'POST', `/repos/${repo}/issues/${number}/comments`, { body: note });
      await call(appToken, 'PATCH', `/repos/${repo}/pulls/${number}`, { state: 'closed' });
      await call(appToken, 'DELETE', `/repos/${repo}/git/refs/heads/${pull.head.ref}`);
    },
    async publish({ files, body }) {
      const branch = `${BRANCH_PREFIX}${today}`;
      git(dir, ['switch', '-C', branch]);
      for (const file of files) writeFileSync(join(dir, file.path), file.text);
      git(dir, ['add', '--', ...files.map((file) => file.path)]);
      git(dir, ['-c', 'user.name=Cockpit dependency fixes', '-c', 'user.email=dependency-fixes@users.noreply.github.com', 'commit', '--no-verify', '-m', `Security fixes for dependencies, ${today}`]);
      git(dir, ['push', 'origin', `HEAD:refs/heads/${branch}`], { token: appToken });
      const pull = await call(appToken, 'POST', `/repos/${repo}/pulls`, { title: `Security fixes for dependencies, ${today}`, head: branch, base: 'main', body });
      return { url: pull.html_url };
    },
    async findIssue() {
      const rows = await call(token, 'GET', `/repos/${repo}/issues?labels=${ISSUE_LABEL}&state=all&per_page=100`);
      const own = rows.filter((row) => !row.pull_request && isOwn(row)).sort((a, b) => b.number - a.number);
      return own[0] ? { number: own[0].number, state: own[0].state, body: own[0].body ?? '' } : null;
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
    const step = failedStep({ recorded, setup: process.env.SETUP_OUTCOME, token: process.env.TOKEN_OUTCOME });
    await reportFailure({ github: githubPorts({ repo, dir: source, token, appToken: token, today }), failed: { step, runUrl } });
    return 0;
  }

  const dryRun = Boolean(args.dryRun);
  const appToken = process.env.APP_TOKEN;
  if (!dryRun && !appToken) {
    process.stderr.write('A real night needs APP_TOKEN, the GitHub App token that opens the pull request. Use --dry-run to read and plan only.\n');
    return 2;
  }
  // A dry run resolves in a copy, so nothing here changes.
  const quiet = onActions();
  const work = dryRun ? mkdtempSync(join(tmpdir(), 'dependency-fixes-')) : source;
  try {
    if (dryRun) copyWorkspace(source, work);
    const readRegistry = registryReader();
    const outcome = await runNight({
      date: today,
      log: (line) => process.stderr.write(`${line}\n`),
      quiet,
      ports: {
        readAlerts: () => readAlerts({ repo, token }),
        readWorkspace: async () => ({ lockfile: readFileSync(join(work, 'pnpm-lock.yaml'), 'utf8'), workspace: readFileSync(join(work, 'pnpm-workspace.yaml'), 'utf8') }),
        registry: readRegistry,
        resolve: async (plan) => resolveIn(work, plan, { run: pnpm, minimumReleaseAgeMinutes: MINIMUM_RELEASE_AGE_MINUTES }),
        now: () => Date.now(),
        ...(dryRun ? {} : { github: githubPorts({ repo, dir: work, token, appToken, today }) }),
      },
    });
    process.stdout.write(renderOutcome(outcome, { dryRun, quiet }));
    return 0;
  } catch (error) {
    // The detail stays in the run log, where the App's token is masked and taken out here as well; only the step goes in the file the issue is written from.
    process.stderr.write(`The night failed: ${redact(error.message, [token, appToken])}\n`);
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
