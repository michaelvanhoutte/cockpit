//
// Unit test over scripts/dependency-fixes.mjs, the real program of the nightly
// dependency fixes, wired as a real night wires it: the real GitHub ports (their
// calls, their tokens, their git pushes to a remote), and only GitHub's answers
// and the npm registry made up ("Merge the green pull request, then switch off
// Dependabot's own", issue 2422). The night's own tests in dependency-night.test.mjs
// use stand-ins for the ports, and a rule tested only with stand-ins wired
// differently from the real program never runs on a real night. So this one
// holds that the ports the program builds are every port the night calls, and
// drives whole nights through them: green at once, a package at fault, `main`
// moving once and moving twice. Nothing leaves this machine: `fetch` is replaced
// and the remote is a folder.
//

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { githubPorts } from '../dependency-fixes.mjs';
import { REQUIRED } from './dependency-ci.mjs';
import { MOST_ROUNDS } from './dependency-search.mjs';
import { missingPorts, runNight } from './dependency-night.mjs';

const REPO = 'o/r';
const DATE = '2026-12-17';
const APP = 'ghs_app_token_value';
const WORKFLOW = 'ghs_workflow_token_value';
const AUTHOR = 'the-app[bot]';
const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

const lockWith = (names, fixed) => `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
${names.map((name) => `      ${name}:\n        specifier: ^1.0.0\n        version: ${fixed.has(name) ? '1.0.1' : '1.0.0'}`).join('\n')}

packages:

${names.map((name) => `  ${name}@${fixed.has(name) ? '1.0.1' : '1.0.0'}:\n    resolution: {integrity: sha512-x}`).join('\n\n')}

snapshots:

${names.map((name) => `  ${name}@${fixed.has(name) ? '1.0.1' : '1.0.0'}: {}`).join('\n')}
`;
const NAMES = ['alpha', 'beta', 'zod', 'gamma'];
const fixedOf = (text) => new Set([...text.matchAll(/^ {2}([\w-]+)@1\.0\.1:/gm)].map((match) => match[1]));

const run = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...IDENTITY } }).trim();

let folder;
let remote;
let work;
let realFetch;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'dependency-wiring-'));
  remote = join(folder, 'remote.git');
  work = join(folder, 'work');
  mkdirSync(work);
  run(folder, ['init', '--bare', '--initial-branch=main', remote]);
  run(work, ['init', '--initial-branch=main']);
  run(work, ['config', 'core.autocrlf', 'false']);
  writeFileSync(join(work, 'pnpm-lock.yaml'), lockWith(NAMES, new Set()));
  run(work, ['add', '.']);
  run(work, ['commit', '-m', 'main']);
  run(work, ['remote', 'add', 'origin', remote]);
  run(work, ['push', 'origin', 'main']);
  realFetch = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  rmSync(folder, { recursive: true, force: true });
});

/** A GitHub that answers as the real one does for these calls, over the folder as the repository. `calls` is every call with the token it carried. */
function github({ faulty = (fixed) => fixed.has('zod'), pulls: seeded = [], refuse, unresolved = false } = {}) {
  const calls = [];
  const pulls = new Map(seeded.map((pull) => [pull.number, pull]));
  const attempts = new Map();
  const shaOfRun = new Map();
  let number = 300;
  const mainSha = () => run(remote, ['rev-parse', 'refs/heads/main']);
  const lockAt = (sha) => run(remote, ['show', `${sha}:pnpm-lock.yaml`]);
  const body = (status, value) => ({ ok: status < 400, status, json: async () => value });

  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace(`/repos/${REPO}`, '');
    const method = init.method ?? 'GET';
    const token = String(init.headers.authorization).replace('Bearer ', '');
    const payload = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, token, payload });
    let match;
    if (method === 'GET' && path === '/actions/workflows/ci.yml/runs') return body(200, { workflow_runs: [{ run_number: 1, id: 1, status: 'completed', conclusion: 'success' }] });
    if (method === 'GET' && path === '/pulls') return body(200, [...pulls.values()].filter((pull) => pull.state === 'open'));
    if (method === 'GET' && path === '/issues') return body(200, []);
    if (method === 'POST' && (path === '/labels' || path === '/issues')) return body(201, {});
    if (method === 'GET' && path === '/branches/main') return body(200, { commit: { sha: mainSha() } });
    if (method === 'POST' && path === '/graphql' && payload.query.includes('markPullRequestReadyForReview')) {
      pulls.get(Number(payload.variables.id)).draft = false;
      return body(200, { data: {} });
    }
    if (method === 'POST' && path === '/graphql') {
      const nodes = [{ isResolved: !unresolved }];
      return body(200, { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes } } } } });
    }
    if (method === 'POST' && path === '/pulls') {
      number += 1;
      const pull = { number, state: 'open', merged: false, draft: payload.draft, body: payload.body, node_id: String(number), html_url: `https://github.com/${REPO}/pull/${number}`, user: { login: AUTHOR }, head: { ref: payload.head, sha: run(remote, ['rev-parse', `refs/heads/${payload.head}`]), repo: { full_name: REPO } } };
      pulls.set(number, pull);
      return body(201, pull);
    }
    if ((match = /^\/pulls\/(\d+)$/.exec(path))) {
      const pull = pulls.get(Number(match[1]));
      if (method === 'GET') {
        // A pull request follows its branch, as on GitHub.
        pull.head.sha = run(remote, ['rev-parse', `refs/heads/${pull.head.ref}`]);
        return body(200, pull);
      }
      if (method === 'PATCH') pull.state = payload.state;
      return body(200, pull);
    }
    if ((match = /^\/issues\/(\d+)\/comments$/.exec(path))) return body(201, {});
    if (method === 'DELETE' && path.startsWith('/git/refs/heads/')) return body(204, null);
    if (method === 'GET' && path === '/actions/runs') {
      const sha = new URL(url).searchParams.get('head_sha');
      const attempt = attempts.get(sha) ?? 1;
      const red = faulty(fixedOf(lockAt(sha)));
      shaOfRun.set(Number.parseInt(sha.slice(0, 6), 16), sha);
      return body(200, { workflow_runs: [{ id: Number.parseInt(sha.slice(0, 6), 16), name: 'CI', status: 'completed', conclusion: red ? 'failure' : 'success', run_attempt: attempt, created_at: '2026-12-17T04:00:00Z', head_sha: sha }] });
    }
    if ((match = /^\/actions\/runs\/(\d+)\/jobs$/.exec(path))) {
      const sha = shaOfRun.get(Number(match[1]));
      const red = faulty(fixedOf(lockAt(sha)));
      return body(200, { total_count: REQUIRED.length, jobs: REQUIRED.map((name) => ({ name, status: 'completed', conclusion: red && name === 'Test' ? 'failure' : 'success' })) });
    }
    if ((match = /^\/actions\/runs\/(\d+)\/rerun-failed-jobs$/.exec(path))) {
      const sha = shaOfRun.get(Number(match[1]));
      attempts.set(sha, (attempts.get(sha) ?? 1) + 1);
      return body(201, {});
    }
    if ((match = /^\/pulls\/(\d+)\/update-branch$/.exec(path))) {
      const pull = pulls.get(Number(match[1]));
      const head = run(remote, ['rev-parse', `refs/heads/${pull.head.ref}`]);
      if (payload.expected_head_sha !== head) return body(422, {});
      const merged = run(remote, ['commit-tree', `${head}^{tree}`, '-p', head, '-p', mainSha(), '-m', 'Merge main']);
      run(remote, ['update-ref', `refs/heads/${pull.head.ref}`, merged]);
      return body(202, {});
    }
    if ((match = /^\/commits\/([0-9a-f]+)$/.exec(path))) return body(200, { parents: run(remote, ['rev-list', '--parents', '-n', '1', match[1]]).split(' ').slice(1).map((sha) => ({ sha })) });
    if ((match = /^\/pulls\/(\d+)\/merge$/.exec(path))) {
      const pull = pulls.get(Number(match[1]));
      if (refuse) return body(refuse, {});
      if (payload.sha !== run(remote, ['rev-parse', `refs/heads/${pull.head.ref}`])) return body(409, {});
      pull.merged = true;
      pull.state = 'closed';
      pull.mergedSha = payload.sha;
      return body(200, { merged: true });
    }
    throw new Error(`the fake GitHub does not know ${method} ${path}`);
  };
  return { calls, pulls, advanceMain: () => run(remote, ['update-ref', 'refs/heads/main', run(remote, ['commit-tree', `${mainSha()}^{tree}`, '-p', mainSha(), '-m', 'somebody merged'])]) };
}

/** A real night, but for the alerts, the registry and the resolve, which are not GitHub's. */
function tonight(fake, { moveMain = [] } = {}) {
  const ports = githubPorts({ repo: REPO, dir: work, token: WORKFLOW, app: async () => APP, today: DATE, timing: { sleep: async () => {}, pollMs: 1, now: (() => { let tick = 0; return () => (tick += 1000); })(), updatePollMs: 1 } });
  // Main moves right after the night's pull request is opened and CI has passed: `moveMain` is how often, one for each time it is looked at.
  const looks = [...moveMain];
  const view = ports.viewPull;
  ports.viewPull = async (number) => {
    if (looks.shift()) fake.advanceMain();
    return view(number);
  };
  return runNight({
    date: DATE,
    repo: REPO,
    ports: {
      readAlerts: async () => NAMES.map((name, index) => ({ number: index + 1, package: name, range: '< 1.0.1', fixed: '1.0.1', severity: 'high' })),
      readWorkspace: async () => ({ lockfile: lockWith(NAMES, new Set()), workspace: 'packages:\n  - apps/*\n' }),
      registry: async () => ({ versions: { '1.0.0': {}, '1.0.1': {} }, time: { '1.0.1': '2026-01-01T00:00:00Z' } }),
      resolve: async (plan) => ({ lockfile: lockWith(NAMES, new Set(plan.forced.map((entry) => entry.name))), files: [] }),
      now: () => Date.parse('2026-12-17T04:17:00Z'),
      github: ports,
    },
  });
}

const writes = (fake) => fake.calls.filter((call) => call.method !== 'GET' && call.path !== '/graphql');
const merges = (fake) => fake.calls.filter((call) => call.path.endsWith('/merge'));

describe('Harness Monitor', () => {
  describe('the program of the nightly dependency fixes builds every port a night calls', () => {
    it('holds every GitHub port, and the ones that merge, so a night cannot go on never merging', () => {
      const ports = githubPorts({ repo: REPO, dir: work, token: WORKFLOW, app: async () => APP, today: DATE });
      assert.deepEqual(missingPorts(ports), []);
    });
  });

  describe('a dependency fixes night, as the program wires it, merges what is green and nothing else', () => {
    it('green at once: one round, merged by squash as the App, at the commit that was pushed', async () => {
      const fake = github({ faulty: () => false });
      const outcome = await tonight(fake);
      assert.equal(outcome.rounds, 1);
      assert.deepEqual(outcome.merge, { merged: true });
      const [call] = merges(fake);
      assert.equal(call.token, APP);
      assert.deepEqual(call.payload, { sha: outcome.pull.sha, merge_method: 'squash' });
      assert.equal(fake.pulls.get(outcome.pull.number).mergedSha, outcome.pull.sha);
    });

    it('the issue is written with the workflow’s token and no call carries a token to a path it has no business with', async () => {
      const fake = github();
      await tonight(fake);
      for (const call of fake.calls) {
        if (call.path === '/issues' || call.path === '/labels') assert.equal(call.token, WORKFLOW, call.path);
        if (/\/merge$|update-branch$/.test(call.path)) assert.equal(call.token, APP, call.path);
      }
    });

    it('zod at fault: the clean pull request is the one that merges, and the draft and the red one never do', async () => {
      const fake = github();
      const outcome = await tonight(fake);
      const merged = [...fake.pulls.values()].filter((pull) => pull.merged);
      assert.equal(merged.length, 1);
      assert.equal(merged[0].number, outcome.pull.number);
      assert.deepEqual([...fixedOf(run(remote, ['show', `${merged[0].mergedSha}:pnpm-lock.yaml`]))].sort(), ['alpha', 'beta', 'gamma']);
      assert.ok(!merged.some((pull) => pull.head.ref.endsWith('/trial')));
      assert.ok(outcome.rounds <= MOST_ROUNDS);
      assert.match(outcome.issue.body, /- `zod` 1: CI failed with 1\.0\.1/);
      assert.doesNotMatch(outcome.issue.body, /alpha|beta|gamma/);
    });

    it('main moved once: it is brought in by GitHub, CI runs again on that merge commit, and that is what merges', async () => {
      const fake = github({ faulty: () => false });
      const outcome = await tonight(fake, { moveMain: [true] });
      assert.equal(outcome.rounds, 2);
      const merged = [...fake.pulls.values()].find((pull) => pull.merged);
      const parents = run(remote, ['rev-list', '--parents', '-n', '1', merged.mergedSha]).split(' ').slice(1);
      assert.equal(parents.length, 2);
      assert.equal(parents[1], run(remote, ['rev-parse', 'refs/heads/main']));
      assert.deepEqual(fake.calls.filter((call) => call.path.endsWith('update-branch')).map((call) => call.payload.expected_head_sha), [parents[0]]);
    });

    it('main moved twice: not merged, still open, and nothing about it is written to the issue', async () => {
      const fake = github({ faulty: () => false });
      const outcome = await tonight(fake, { moveMain: [true, true] });
      assert.equal(outcome.merge.why, 'main-moved');
      assert.deepEqual(merges(fake), []);
      assert.equal(fake.pulls.get(outcome.pull.number).state, 'open');
      assert.deepEqual(writes(fake).filter((call) => call.path === '/issues' || call.path === '/labels'), []);
    });

    it('a pull request from a fork with the same branch name is not touched, and is not what merges', async () => {
      const lookalike = { number: 9, state: 'open', merged: false, draft: false, body: '<!-- dependency-fixes -->', user: { login: 'someone' }, head: { ref: `dependency-fixes/${DATE}`, sha: 'x', repo: { full_name: 'evil/r' } } };
      const fake = github({ faulty: () => false, pulls: [lookalike] });
      await tonight(fake);
      assert.ok(!fake.calls.some((call) => call.path === '/pulls/9' && call.method !== 'GET'));
      assert.equal(lookalike.merged, false);
    });

    it('GitHub refuses the merge: the pull request stays open and the issue says so, with the same words however GitHub refused', async () => {
      const fake = github({ faulty: () => false, refuse: 405 });
      const outcome = await tonight(fake);
      assert.equal(outcome.merge.refused, true);
      assert.equal(fake.pulls.get(outcome.pull.number).state, 'open');
      assert.match(outcome.issue.body, /GitHub would not merge tonight's pull request/);
    });

    it('an unresolved conversation: not merged, and not said to be refused', async () => {
      const fake = github({ faulty: () => false, unresolved: true });
      const outcome = await tonight(fake);
      assert.equal(outcome.merge.why, 'conversation');
      assert.deepEqual(merges(fake), []);
    });
  });
});
