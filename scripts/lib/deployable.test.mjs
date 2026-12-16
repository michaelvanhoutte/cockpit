import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { decideDeploy } from './deployable.mjs';

// main's history, oldest first.
const [OLD, COMMIT, NEWER] = ['a', 'b', 'c'].map((letter) => letter.repeat(40));
const HISTORY = [OLD, COMMIT, NEWER];

let number = 0;
const run = (sha, over = {}) => ({
  path: '.github/workflows/ci.yml',
  event: 'push',
  head_branch: 'main',
  head_sha: sha,
  run_number: (number += 1),
  status: 'completed',
  conclusion: 'success',
  ...over,
});
const ran = (sha, ...states) => ({ sha, states: states.length ? states : ['success', 'in_progress'] });

/** An `io` over plain lists: `runs` of CI, and each environment's deployments, newest last. */
function io({ runs = [], staging = [], production = [], ...over } = {}) {
  const of = { staging, production };
  return {
    commit: (given) => HISTORY.find((sha) => sha.startsWith(given)) ?? null,
    onMain: (sha) => HISTORY.includes(sha),
    ciRun: (sha) => runs.find((each) => each.head_sha === sha) ?? null,
    recentRuns: () => runs,
    lastDeployment: (name) => of[name].at(-1) ?? null,
    deploymentsOf: (name, sha) => of[name].filter((each) => each.sha === sha),
    isOlder: (sha, than) => HISTORY.indexOf(sha) < HISTORY.indexOf(than),
    ...over,
  };
}

const ask = (environment, edge, wanted = COMMIT) => decideDeploy({ environment, wanted }, io(edge));

const broken = () => {
  throw new Error('HTTP 502');
};

describe('Infrastructure', () => {
  describe('only a commit that passed is deployed', () => {
    for (const { situation, edge, staging, production } of [
      { situation: 'passed, and it ran on staging', edge: { runs: [run(COMMIT)], staging: [ran(COMMIT)] }, staging: true, production: true },
      { situation: 'passed, and it never ran on staging', edge: { runs: [run(COMMIT)], staging: [ran(OLD)] }, staging: true, production: /never ran on staging/ },
      {
        situation: 'passed, and its deploy to staging failed its health check',
        edge: { runs: [run(COMMIT)], staging: [ran(COMMIT, 'failure', 'in_progress')] },
        staging: true,
        production: /never ran on staging/,
      },
      { situation: 'failed', edge: { runs: [run(COMMIT, { conclusion: 'failure' })], staging: [ran(COMMIT)] }, staging: /did not pass/, production: /did not pass/ },
      { situation: 'was cancelled', edge: { runs: [run(COMMIT, { conclusion: 'cancelled' })], staging: [ran(COMMIT)] }, staging: /was cancelled/, production: /was cancelled/ },
      {
        situation: 'is still running, a re-run included',
        edge: { runs: [run(COMMIT, { status: 'in_progress', conclusion: null })], staging: [ran(COMMIT)] },
        staging: /not finished/,
        production: /not finished/,
      },
      { situation: 'never ran', edge: { staging: [ran(COMMIT)] }, staging: /no full run/, production: /no full run/ },
      {
        situation: 'passed only as a pull request',
        edge: { runs: [run(COMMIT, { event: 'pull_request' })], staging: [ran(COMMIT)] },
        staging: /no full run/,
        production: /no full run/,
      },
      {
        situation: 'passed, but a newer commit is already deployed',
        edge: { runs: [run(COMMIT)], staging: [ran(COMMIT), ran(NEWER)], production: [ran(NEWER)] },
        staging: /newer commit, ccccccc, already was/,
        production: true,
      },
      {
        situation: 'passed, but a newer commit was deployed and its health check failed',
        edge: { runs: [run(COMMIT)], staging: [ran(COMMIT), ran(NEWER, 'failure', 'in_progress')] },
        staging: /newer commit, ccccccc, already was/,
        production: true,
      },
    ]) {
      for (const [environment, expected] of Object.entries({ staging, production })) {
        it(`main's full run ${situation}: ${environment} ${expected === true ? 'deploys it' : 'refuses it'}`, () => {
          const answer = ask(environment, edge);
          assert.equal(answer.deploy, expected === true, answer.reason);
          assert.equal(answer.sha, COMMIT);
          assert.equal(answer.unread, false);
          if (expected !== true) assert.match(answer.reason, expected);
        });
      }
    }

    it('refuses, saying what could not be read, when any answer it needs cannot be', () => {
      const edge = { runs: [run(COMMIT)], staging: [ran(COMMIT)] };
      for (const [environment, needs] of Object.entries({
        staging: ['commit', 'onMain', 'ciRun', 'lastDeployment', 'isOlder'],
        production: ['commit', 'onMain', 'ciRun', 'deploymentsOf'],
      })) {
        for (const need of needs) {
          const answer = ask(environment, { ...edge, [need]: broken });
          assert.equal(answer.deploy, false, `${environment} ${need}`);
          assert.equal(answer.unread, true, `${environment} ${need}`);
          assert.match(answer.reason, /could not be read: HTTP 502/);
        }
      }
    });

    it('refuses what is not a commit of main', () => {
      for (const environment of ['staging', 'production']) {
        assert.match(ask(environment, {}, 'main').reason, /not a commit/);
        assert.match(ask(environment, {}, 'dddd').reason, /not a commit/);
        assert.match(ask(environment, { commit: () => 'd'.repeat(40) }, 'dddd').reason, /not on main/);
      }
    });

    it('takes an abbreviated commit, and answers with the full one', () => {
      assert.equal(ask('production', { runs: [run(COMMIT)], staging: [ran(COMMIT)] }, ' bbbbbbb ').sha, COMMIT);
    });
  });

  describe('with no commit named, each environment takes its own default', () => {
    it('gives staging the newest commit that passed, not the newest commit', () => {
      const runs = [run(OLD), run(COMMIT), run(NEWER, { conclusion: 'failure' })];
      const answer = ask('staging', { runs, staging: [ran(OLD)] }, '');
      assert.deepEqual([answer.deploy, answer.sha], [true, COMMIT]);
      assert.match(ask('staging', { runs: [runs[2]] }, '').reason, /no recent one passed/);
    });

    it('gives production what staging runs now, not the newest commit that passed', () => {
      const runs = [run(COMMIT), run(NEWER)];
      const answer = ask('production', { runs, staging: [ran(OLD, 'inactive', 'success'), ran(COMMIT)] }, '');
      assert.deepEqual([answer.deploy, answer.sha], [true, COMMIT]);
    });

    it('refuses production while what staging runs is not certain', () => {
      const runs = [run(COMMIT), run(NEWER)];
      const answer = ask('production', { runs, staging: [ran(COMMIT), ran(NEWER, 'in_progress')] }, '');
      assert.equal(answer.deploy, false);
      assert.match(answer.reason, /has not finished/);
      const failed = ask('production', { runs, staging: [ran(COMMIT), ran(NEWER, 'failure', 'in_progress')] }, '');
      assert.deepEqual([failed.deploy, /failed/.test(failed.reason)], [false, true]);
      assert.equal(ask('production', { runs }, '').deploy, false);
    });
  });
});
