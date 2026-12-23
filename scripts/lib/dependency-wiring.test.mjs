//
// Unit test over scripts/dependency-fixes.mjs, the real program of the nightly
// dependency fixes, wired as a real night wires it: the real GitHub ports (their
// calls, their tokens, their git push to a remote), and only GitHub's answers
// and the npm registry made up ("Merge the green pull request, then switch off
// Dependabot's own", issue 2422). The night's own tests in dependency-night.test.mjs
// use stand-ins for the ports and hold every outcome; dependency-git.test.mjs holds
// the git side. What only this file can prove is that the ports the program builds
// are every port the night calls, and that they speak to GitHub as GitHub expects:
// the path, the token and the payload of each call. So it makes one night through a
// real git remote (green, with `main` moving once, which calls the most ports) and
// calls the rest of the ports one by one. Nothing leaves this machine: `fetch` is
// replaced and the remote is a folder.
//

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { githubPorts } from '../dependency-fixes.mjs';
import { MERGE_CHECKS, REQUIRED } from './dependency-ci.mjs';
import { missingPorts, runNight } from './dependency-night.mjs';

const REPO = 'o/r';
const DATE = '2026-12-17';
const APP = 'ghs_app_token_value';
const WORKFLOW = 'ghs_workflow_token_value';
const AUTHOR = 'the-app[bot]';
const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const TIMING = { sleep: async () => {}, pollMs: 1, updatePollMs: 1 };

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
const NAMES = ['alpha', 'beta'];

const run = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...IDENTITY } }).trim();
const clock = () => {
  let tick = 0;
  return () => (tick += 1000);
};

let folder;
let realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  if (folder) rmSync(folder, { recursive: true, force: true });
  folder = undefined;
});

/** A repository on this machine: a bare remote holding `main`, and a working copy of it. */
function repository() {
  folder = mkdtempSync(join(tmpdir(), 'dependency-wiring-'));
  const remote = join(folder, 'remote.git');
  const work = join(folder, 'work');
  mkdirSync(work);
  run(folder, ['init', '--bare', '--initial-branch=main', remote]);
  run(work, ['init', '--initial-branch=main']);
  run(work, ['config', 'core.autocrlf', 'false']);
  writeFileSync(join(work, 'pnpm-lock.yaml'), lockWith(NAMES, new Set()));
  run(work, ['add', '.']);
  run(work, ['commit', '-m', 'main']);
  run(work, ['remote', 'add', 'origin', remote]);
  run(work, ['push', 'origin', 'main']);
  return { remote, work };
}

const body = (status, value) => ({ ok: status < 400, status, json: async () => value });

/** Every call made through `fetch`, with the token it carried; `answer` gives GitHub's reply for one. */
function fakeGitHub(answer) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace(`/repos/${REPO}`, '');
    const call = { method: init.method ?? 'GET', path, token: String(init.headers.authorization).replace('Bearer ', ''), payload: init.body ? JSON.parse(init.body) : undefined, url: new URL(url) };
    calls.push(call);
    const reply = answer(call);
    if (!reply) throw new Error(`the fake GitHub does not know ${call.method} ${path}`);
    return reply;
  };
  return calls;
}

/** A GitHub that answers as the real one does for a whole night, over `remote` as the repository. */
function nightOnGitHub({ remote, seeded = [] }) {
  const pulls = new Map(seeded.map((pull) => [pull.number, pull]));
  let number = 300;
  const mainSha = () => run(remote, ['rev-parse', 'refs/heads/main']);
  const branchAt = (sha) => run(remote, ['for-each-ref', '--points-at', sha, '--format=%(refname:short)', 'refs/heads/']).split('\n')[0];
  const lock = (sha) => run(remote, ['show', `${sha}:pnpm-lock.yaml`]);
  const runId = (sha) => Number.parseInt(sha.slice(0, 6), 16);
  const FORK_RUN = 99;
  const calls = fakeGitHub(({ method, path, payload, url }) => {
    let match;
    if (method === 'GET' && path === '/actions/workflows/ci.yml/runs') return body(200, { workflow_runs: [{ run_number: 1, id: 1, status: 'completed', conclusion: 'success' }] });
    if (method === 'GET' && path === '/pulls') return body(200, [...pulls.values()].filter((pull) => pull.state === 'open'));
    if (method === 'GET' && path === '/issues') return body(200, []);
    if (method === 'POST' && (path === '/labels' || path === '/issues')) return body(201, {});
    if (method === 'GET' && path === '/branches/main') return body(200, { commit: { sha: mainSha() } });
    if (method === 'POST' && path === '/graphql') {
      const nodes = [{ isResolved: true }];
      return body(200, { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes } } } } });
    }
    if (method === 'POST' && path === '/pulls') {
      number += 1;
      const pull = { number, state: 'open', merged: false, draft: payload.draft, body: payload.body, node_id: String(number), html_url: `https://github.com/${REPO}/pull/${number}`, user: { login: AUTHOR }, base: { ref: payload.base }, head: { ref: payload.head, sha: run(remote, ['rev-parse', `refs/heads/${payload.head}`]), repo: { full_name: REPO } } };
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
    if (/^\/issues\/(\d+)\/comments$/.test(path)) return body(201, {});
    if (method === 'DELETE' && path.startsWith('/git/refs/heads/')) return body(204, null);
    if (method === 'GET' && path === '/actions/runs') {
      const sha = url.searchParams.get('head_sha');
      const own = { id: runId(sha), name: 'CI', event: 'pull_request', head_branch: branchAt(sha), head_repository: { full_name: REPO }, status: 'completed', conclusion: 'success', run_attempt: 1, created_at: '2026-12-17T04:00:00Z', head_sha: sha };
      // Somebody pushed the same public commit to a fork: its run is newer, and red.
      const fork = { ...own, id: FORK_RUN, head_repository: { full_name: 'evil/r' }, conclusion: 'failure', created_at: '2026-12-17T05:00:00Z' };
      const beside = MERGE_CHECKS.map((name, index) => ({ ...own, id: own.id + index + 1, name, event: 'pull_request_target' }));
      return body(200, { workflow_runs: [fork, own, ...beside] });
    }
    if ((match = /^\/actions\/runs\/(\d+)\/jobs$/.exec(path))) {
      const failed = Number(match[1]) === FORK_RUN;
      return body(200, { total_count: REQUIRED.length + MERGE_CHECKS.length, jobs: [...REQUIRED, ...MERGE_CHECKS].map((name) => ({ name, status: 'completed', conclusion: failed ? 'failure' : 'success' })) });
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
      if (payload.sha !== run(remote, ['rev-parse', `refs/heads/${pull.head.ref}`])) return body(409, {});
      pull.merged = true;
      pull.state = 'closed';
      pull.mergedSha = payload.sha;
      return body(200, { merged: true });
    }
    return undefined;
  });
  return { calls, pulls, advanceMain: () => run(remote, ['update-ref', 'refs/heads/main', run(remote, ['commit-tree', `${mainSha()}^{tree}`, '-p', mainSha(), '-m', 'somebody merged'])]) };
}

const ports = (dir = '.') => githubPorts({ repo: REPO, dir, token: WORKFLOW, app: async () => APP, today: DATE, timing: { ...TIMING, now: clock() } });

describe('Harness Monitor', () => {
  describe('the program of the nightly dependency fixes builds every port a night calls', () => {
    it('holds every GitHub port, and the ones that merge, so a night cannot go on never merging', () => {
      assert.deepEqual(missingPorts(githubPorts({ repo: REPO, dir: '.', token: WORKFLOW, app: async () => APP, today: DATE })), []);
    });
  });

  describe('a dependency fixes night, as the program wires it, merges what is green and nothing else', () => {
    it('one real night: green, main moved once, a fork’s red run for the same commit and a lookalike pull request beside it; each call carries the right token', async () => {
      const { remote, work } = repository();
      const lookalike = { number: 9, state: 'open', merged: false, draft: false, body: '<!-- dependency-fixes -->', user: { login: 'someone' }, base: { ref: 'main' }, head: { ref: `dependency-fixes/${DATE}`, sha: 'x', repo: { full_name: 'evil/r' } } };
      const fake = nightOnGitHub({ remote, seeded: [lookalike] });
      const github = ports(work);
      // Main moves once, after the night's pull request is opened and before it is first looked at.
      const view = github.viewPull;
      let looks = 0;
      github.viewPull = async (number) => {
        if ((looks += 1) === 1) fake.advanceMain();
        return view(number);
      };
      const outcome = await runNight({
        date: DATE,
        repo: REPO,
        ports: {
          readAlerts: async () => NAMES.map((name, index) => ({ number: index + 1, package: name, range: '< 1.0.1', fixed: '1.0.1', severity: 'high' })),
          readWorkspace: async () => ({ lockfile: lockWith(NAMES, new Set()), workspace: 'packages:\n  - apps/*\n' }),
          registry: async () => ({ versions: { '1.0.0': {}, '1.0.1': {} }, time: { '1.0.1': '2026-01-01T00:00:00Z' } }),
          resolve: async (plan) => ({ lockfile: lockWith(NAMES, new Set(plan.forced.map((entry) => entry.name))), files: [] }),
          now: () => Date.parse('2026-12-17T04:17:00Z'),
          github,
        },
      });

      // Brought in by GitHub, CI again on that merge commit, and that commit merged, by squash, as the App.
      assert.equal(outcome.rounds, 2);
      assert.deepEqual(outcome.merge, { merged: true });
      const merged = [...fake.pulls.values()].find((pull) => pull.merged);
      const parents = run(remote, ['rev-list', '--parents', '-n', '1', merged.mergedSha]).split(' ').slice(1);
      assert.equal(parents.length, 2);
      assert.equal(parents[1], run(remote, ['rev-parse', 'refs/heads/main']));
      const updates = fake.calls.filter((call) => call.path.endsWith('update-branch'));
      assert.deepEqual(updates.map((call) => call.payload), [{ expected_head_sha: parents[0] }]);
      const [merge, ...more] = fake.calls.filter((call) => call.path.endsWith('/merge'));
      assert.deepEqual(more, []);
      assert.deepEqual(merge.payload, { sha: merged.mergedSha, merge_method: 'squash' });

      // The App writes to pull requests and merges; the workflow's token reads CI and writes the issue.
      for (const call of fake.calls) {
        if (/\/merge$|update-branch$|^\/pulls(\/\d+)?$/.test(call.path) && call.method !== 'GET') assert.equal(call.token, APP, `${call.method} ${call.path}`);
        if (call.path === '/issues' || call.path === '/labels' || call.path.startsWith('/actions/')) assert.equal(call.token, WORKFLOW, call.path);
      }
      assert.ok(!fake.calls.some((call) => call.path === '/pulls/9' && call.method !== 'GET'));
      assert.equal(lookalike.merged, false);
    });

    it('the call that makes a draft ready is the App’s, by the pull request’s id; GitHub saying no is an error', async () => {
      let errors;
      const calls = fakeGitHub(({ method, path, payload }) => {
        if (method === 'GET' && path === '/pulls/5') return body(200, { node_id: 'PR_node' });
        if (path === '/graphql') return body(200, { errors: payload.variables.id === 'PR_node' ? errors : undefined, data: {} });
        return undefined;
      });
      await ports().markReady(5);
      const mutation = calls.find((call) => call.path === '/graphql');
      assert.equal(mutation.token, APP);
      assert.match(mutation.payload.query, /markPullRequestReadyForReview/);
      errors = [{ message: 'no' }];
      await assert.rejects(ports().markReady(5), /would not mark/);
    });

    it('running the failed part again is the workflow’s call on the pull request’s own run, never a fork’s run of the same commit', async () => {
      const run = (id, repo, branch) => ({ id, name: 'CI', event: 'pull_request', head_branch: branch, head_repository: { full_name: repo }, created_at: id === 2 ? '2026-12-17T05:00:00Z' : '2026-12-17T04:00:00Z' });
      let listed = [run(2, 'evil/r', `dependency-fixes/${DATE}`), run(1, REPO, `dependency-fixes/${DATE}`)];
      const calls = fakeGitHub(({ path }) => (path === '/actions/runs' ? body(200, { workflow_runs: listed }) : path.endsWith('/rerun-failed-jobs') ? body(201, {}) : undefined));
      await ports().ci.rerun({ sha: 'abc', branch: `dependency-fixes/${DATE}` });
      const rerun = calls.find((call) => call.method === 'POST');
      assert.deepEqual([rerun.path, rerun.token], ['/actions/runs/1/rerun-failed-jobs', WORKFLOW]);
      assert.equal(calls[0].url.searchParams.get('head_sha'), 'abc');
      listed = [run(2, 'evil/r', `dependency-fixes/${DATE}`)];
      await assert.rejects(ports().ci.rerun({ sha: 'abc', branch: `dependency-fixes/${DATE}` }), /no run of CI/);
    });

    it('closing a pull request is the App’s: a note, the close, and the branch deleted', async () => {
      const calls = fakeGitHub(({ method, path }) => (method === 'GET' && path === '/pulls/5' ? body(200, { head: { ref: `dependency-fixes/${DATE}` } }) : method === 'DELETE' ? body(204, null) : body(200, {})));
      await ports().closePull(5, 'Closed.');
      assert.deepEqual(calls.map((call) => [call.method, call.path, call.token]), [['GET', '/pulls/5', APP], ['POST', '/issues/5/comments', APP], ['PATCH', '/pulls/5', APP], ['DELETE', `/git/refs/heads/dependency-fixes/${DATE}`, APP]]);
      assert.equal(calls[2].payload.state, 'closed');
    });

    it('a merge GitHub refuses comes back with GitHub’s status, and a branch that cannot be brought in with nothing', async () => {
      fakeGitHub(({ path }) => (path === '/pulls/5/merge' ? body(405, {}) : path === '/pulls/5/update-branch' ? body(422, {}) : undefined));
      assert.deepEqual(await ports().merge({ number: 5, sha: 'abc', method: 'squash' }), { merged: false, status: 405 });
      assert.deepEqual(await ports().updateBranch({ number: 5, expected: 'abc', main: 'def' }), {});
    });
  });
});
