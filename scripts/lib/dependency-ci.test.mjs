//
// Unit test over scripts/lib/dependency-ci.mjs: what the nightly dependency fixes
// make of CI's answer ("Find the package that breaks CI, leave it out and list
// it", issue 2421). Red, green, cancelled, missing and timed out are different
// answers, and only red blames a package. Runs and jobs are plain data and the
// clock is handed in.
//

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { MERGE_CHECKS, REQUIRED, answerOf, mainState, pickRun, waitForAnswer, waitForMergeChecks } from './dependency-ci.mjs';

const REPO = 'o/r';
const BRANCH = 'dependency-fixes/2026-12-17';
const job = (name, conclusion, status = 'completed') => ({ name, conclusion, status });
const OURS = { repo: REPO, branch: BRANCH };
const all = (conclusion) => REQUIRED.map((name) => job(name, conclusion));

describe('Harness Monitor', () => {
  describe('the nightly dependency fixes read the required checks, and only red blames a package', () => {
    for (const row of [
      { situation: 'every required check passed', jobs: all('success'), answer: 'green' },
      { situation: 'a skipped check counts as passed, as it does on GitHub', jobs: [job('Test', 'success'), job('E2E (F3)', 'skipped'), job('Checks', 'success')], answer: 'green' },
      { situation: 'one required check failed', jobs: [job('Test', 'success'), job('E2E (F3)', 'failure'), job('Checks', 'success')], answer: 'red', detail: 'E2E (F3) failed' },
      { situation: 'the runner and its fan-in carry one name and the runner failed', jobs: [job('Test', 'success'), job('Test', 'failure'), job('E2E (F3)', 'success'), job('Checks', 'success')], answer: 'red' },
      { situation: 'one required check was cancelled', jobs: [job('Test', 'success'), job('E2E (F3)', 'cancelled'), job('Checks', 'success')], answer: 'none', detail: 'cancelled' },
      { situation: 'one required check timed out', jobs: [job('Test', 'timed_out'), job('E2E (F3)', 'success'), job('Checks', 'success')], answer: 'none', detail: 'timed out' },
      { situation: 'one required check is missing', jobs: [job('Test', 'success'), job('Checks', 'success')], answer: 'none', detail: 'missing' },
      { situation: 'a failure beside a cancelled check is still a failure', jobs: [job('Test', 'failure'), job('E2E (F3)', 'cancelled'), job('Checks', 'success')], answer: 'red' },
      { situation: 'a check that never finished', jobs: [job('Test', null, 'in_progress'), job('E2E (F3)', 'success'), job('Checks', 'success')], answer: 'none', detail: 'not finished' },
      { situation: 'other checks failing, which no branch protection asks for', jobs: [...all('success'), job('Widget', 'failure'), job('Test Explorer', 'failure')], answer: 'green' },
      { situation: 'no jobs at all', jobs: [], answer: 'none', detail: 'missing' },
    ]) {
      it(row.situation, () => {
        const result = answerOf(row.jobs);
        assert.equal(result.answer, row.answer);
        if (row.detail) assert.equal(result.detail, row.detail);
      });
    }
  });

  describe('the nightly dependency fixes merge only where every required check passed in fact', () => {
    it('solid: every job of every required name concluded success', () => {
      assert.equal(answerOf(all('success')).solid, true);
      assert.equal(answerOf([job('Test', 'success'), job('Test', 'success'), job('E2E (F3)', 'success'), job('Checks', 'success')]).solid, true);
    });

    it('not solid: a skipped required job is green for GitHub and still not merged on', () => {
      const result = answerOf([job('Test', 'success'), job('E2E (F3)', 'skipped'), job('Checks', 'success')]);
      assert.equal(result.answer, 'green');
      assert.equal(result.solid, false);
    });

    it('not solid: red, cancelled, missing', () => {
      assert.equal(answerOf([job('Test', 'failure'), job('E2E (F3)', 'success'), job('Checks', 'success')]).solid, false);
      assert.equal(answerOf([job('Test', 'success'), job('E2E (F3)', 'cancelled'), job('Checks', 'success')]).solid, false);
      assert.equal(answerOf([]).solid, false);
    });
  });

  describe('the nightly dependency fixes merge only once the required checks beside CI passed', () => {
    const run = (name, extra = {}) => ({ id: MERGE_CHECKS.indexOf(name) + 1, name, status: 'completed', run_attempt: 1, created_at: '2026-12-17T04:00:00Z', event: 'pull_request_target', head_branch: BRANCH, head_repository: { full_name: REPO }, ...extra });
    const [reviews, approval] = MERGE_CHECKS;
    const both = [run(reviews), run(approval)];
    /** The answer where the n-th read lists `reads[n]` (the last keeps holding) and run `failed` did not pass. */
    const wait = async (reads, { failed } = {}) => {
      let at = 0;
      let looks = 0;
      const io = { now: () => at, sleep: async (ms) => { at += ms; }, runs: async () => reads[Math.min(looks++, reads.length - 1)], jobs: async (id) => [job('What needs approval', 'success'), job(MERGE_CHECKS[(id - 1) % 10], id === failed ? 'failure' : 'success')] };
      return { ...(await waitForMergeChecks({ io, sha: 'a', repo: REPO, branch: BRANCH, limitMs: 5 * 60_000, pollMs: 30_000 })), waited: at };
    };

    for (const row of [
      { situation: 'both passed', reads: [both], passed: true },
      { situation: 'one still running, and passed later', reads: [[both[0], run(approval, { status: 'in_progress' })], both], passed: true },
      { situation: 'one still running at the limit', reads: [[both[0], run(approval, { status: 'queued' })]], passed: false, name: approval, detail: 'not finished', waited: 5 * 60_000 },
      { situation: 'one failed', reads: [both], failed: 1, passed: false, name: reviews, detail: 'failed' },
      { situation: 'one never started', reads: [[both[0]]], passed: false, name: approval, detail: 'missing', waited: 5 * 60_000 },
      { situation: 'one passed on a fork alone, for the same commit', reads: [[both[0], run(approval, { head_repository: { full_name: 'evil/r' } })]], passed: false, name: approval, detail: 'missing' },
      { situation: 'one started again a moment later, and failed that time', reads: [both, [...both, run(approval, { id: 12, created_at: '2026-12-17T04:20:00Z' })]], failed: 12, passed: false, name: approval, detail: 'failed' },
    ]) {
      it(`${row.situation}: ${row.passed ? 'merges' : 'does not merge, and says which'}`, async () => {
        const result = await wait(row.reads, { failed: row.failed });
        for (const key of ['passed', 'name', 'detail', 'waited']) if (key in row) assert.equal(result[key], row[key], key);
      });
    }

    it('gives up on a read that keeps failing', async () => {
      const io = { now: () => 0, sleep: async () => {}, runs: async () => { throw new Error('502'); }, jobs: async () => [] };
      await assert.rejects(waitForMergeChecks({ io, sha: 'a', repo: REPO, branch: BRANCH, limitMs: 5 * 60_000, pollMs: 30_000 }), /502/);
    });

    it('knows every check branch protection requires', () => {
      const payload = JSON.parse(readFileSync(new URL('../../.github/branch-protection.json', import.meta.url), 'utf8'));
      assert.deepEqual([...REQUIRED, ...MERGE_CHECKS].sort(), payload.required_status_checks.contexts.toSorted());
    });
  });

  describe('the nightly dependency fixes do not start while main is red', () => {
    const run = (run_number, conclusion, extra = {}) => ({ run_number, conclusion, status: 'completed', id: run_number * 10, ...extra });

    it('is red when the newest finished run of CI on main failed or timed out', () => {
      assert.equal(mainState([run(5, 'success'), run(6, 'failure')]).red, true);
      assert.equal(mainState([run(5, 'success'), run(6, 'timed_out')]).red, true);
      assert.equal(mainState([run(6, 'failure'), run(5, 'success')]).run.id, 60);
    });

    it('is not red when it passed, or when a later failure was overtaken by a green run', () => {
      assert.equal(mainState([run(6, 'failure'), run(7, 'success')]).red, false);
    });

    it('does not read a cancelled run as an answer, since a merge replaces a waiting run', () => {
      assert.equal(mainState([run(5, 'failure'), run(6, 'cancelled')]).red, true);
      assert.equal(mainState([run(5, 'success'), run(6, 'cancelled')]).red, false);
    });

    it('is not red when there is no finished run to read', () => {
      assert.deepEqual(mainState([]), { red: false });
      assert.deepEqual(mainState([run(6, null, { status: 'in_progress' })]), { red: false });
    });
  });

  describe('the nightly dependency fixes wait for a round of CI, and one that never ends cannot take the night', () => {
    /** A clock that moves only as the wait sleeps. */
    function clock() {
      let at = 0;
      return { now: () => at, sleep: async (ms) => { at += ms; } };
    }
    const done = (extra = {}) => ({ id: 7, name: 'CI', status: 'completed', conclusion: 'success', run_attempt: 1, created_at: '2026-12-17T04:00:00Z', event: 'pull_request', head_branch: BRANCH, head_repository: { full_name: REPO }, ...extra });

    it('answers at once when the run is finished', async () => {
      const io = { ...clock(), runs: async () => [done()], jobs: async () => all('success') };
      const result = await waitForAnswer({ io, sha: 'a', repo: REPO, branch: BRANCH, limitMs: 25 * 60_000, pollMs: 30_000 });
      assert.deepEqual([result.answer, result.runId, result.attempt], ['green', 7, 1]);
    });

    it('waits through a run that is still going, then answers', async () => {
      let polls = 0;
      const io = { ...clock(), runs: async () => [done({ status: polls++ < 3 ? 'in_progress' : 'completed' })], jobs: async () => [job('Test', 'failure'), job('E2E (F3)', 'success'), job('Checks', 'success')] };
      assert.equal((await waitForAnswer({ io, sha: 'a', repo: REPO, branch: BRANCH, limitMs: 25 * 60_000, pollMs: 30_000 })).answer, 'red');
      assert.equal(polls, 4);
    });

    it('gives no answer, and says it never ended, when the run is still going at the limit', async () => {
      const c = clock();
      const io = { ...c, runs: async () => [done({ status: 'in_progress', conclusion: null })], jobs: async () => assert.fail('no jobs of a run that has not ended') };
      const result = await waitForAnswer({ io, sha: 'a', repo: REPO, branch: BRANCH, limitMs: 25 * 60_000, pollMs: 30_000 });
      assert.deepEqual([result.answer, result.detail], ['none', 'never ended']);
      assert.ok(c.now() <= 25 * 60_000 + 30_000);
    });

    it('gives no answer when no run ever started', async () => {
      const io = { ...clock(), runs: async () => [], jobs: async () => [] };
      const result = await waitForAnswer({ io, sha: 'a', repo: REPO, branch: BRANCH, limitMs: 25 * 60_000, pollMs: 30_000 });
      assert.deepEqual([result.answer, result.detail], ['none', 'missing']);
    });

    it('reads a run cancelled with no jobs as cancelled', async () => {
      const io = { ...clock(), runs: async () => [done({ conclusion: 'cancelled' })], jobs: async () => [] };
      assert.equal((await waitForAnswer({ io, sha: 'a', repo: REPO, branch: BRANCH, limitMs: 25 * 60_000, pollMs: 30_000 })).detail, 'cancelled');
    });

    it('after a re-run, waits for the later attempt and not for the one it ran again', async () => {
      let polls = 0;
      const io = {
        ...clock(),
        runs: async () => [polls++ === 0 ? done({ conclusion: 'failure' }) : done({ run_attempt: 2 })],
        jobs: async () => all('success'),
      };
      const result = await waitForAnswer({ io, sha: 'a', repo: REPO, branch: BRANCH, after: 1, limitMs: 25 * 60_000, pollMs: 30_000 });
      assert.deepEqual([result.answer, result.attempt], ['green', 2]);
    });

    it('gives up on a read that keeps failing, and not on one that fails once', async () => {
      let polls = 0;
      const once = { ...clock(), runs: async () => { if (polls++ === 0) throw new Error('502'); return [done()]; }, jobs: async () => all('success') };
      assert.equal((await waitForAnswer({ io: once, sha: 'a', repo: REPO, branch: BRANCH, limitMs: 25 * 60_000, pollMs: 30_000 })).answer, 'green');
      const always = { ...clock(), runs: async () => { throw new Error('502'); }, jobs: async () => [] };
      await assert.rejects(waitForAnswer({ io: always, sha: 'a', repo: REPO, branch: BRANCH, limitMs: 25 * 60_000, pollMs: 30_000 }), /502/);
    });

    it('takes only the workflow CI, and the newest of it', () => {
      const runs = [done({ id: 1, created_at: '2026-12-17T04:00:00Z' }), done({ id: 2, name: 'CodeQL', created_at: '2026-12-17T05:00:00Z' }), done({ id: 3, created_at: '2026-12-17T04:30:00Z' })];
      assert.equal(pickRun(runs, OURS).id, 3);
      assert.equal(pickRun([done({ name: 'CodeQL' })], OURS), null);
    });

    it('takes only a run of this repository, for a pull request, on the branch the night pushed', () => {
      const ours = done({ id: 1, created_at: '2026-12-17T04:00:00Z' });
      const newer = { created_at: '2026-12-17T05:00:00Z' };
      for (const [situation, other] of [
        ['a fork that pushed the same commit', done({ ...newer, id: 2, head_repository: { full_name: 'evil/r' } })],
        ['a repository whose name only starts the same', done({ ...newer, id: 2, head_repository: { full_name: 'o/r2' } })],
        ['a run for a push, not a pull request', done({ ...newer, id: 2, event: 'push' })],
        ['a run on another branch', done({ ...newer, id: 2, head_branch: 'main' })],
        ['a run without a repository', done({ ...newer, id: 2, head_repository: null })],
      ]) {
        assert.equal(pickRun([ours, other], OURS).id, 1, situation);
      }
      assert.equal(pickRun([done({ head_repository: { full_name: 'O/R' } })], OURS).id, 7);
      assert.equal(pickRun([ours], { repo: REPO }), null);
      assert.equal(pickRun([ours], { branch: BRANCH }), null);
    });

    it('waits for the pull request’s own run, not a newer one a fork made', async () => {
      const fork = done({ id: 2, conclusion: 'failure', created_at: '2026-12-17T05:00:00Z', head_repository: { full_name: 'evil/r' } });
      const io = { ...clock(), runs: async () => [fork, done()], jobs: async (id) => (id === 2 ? all('failure') : all('success')) };
      const result = await waitForAnswer({ io, sha: 'a', repo: REPO, branch: BRANCH, limitMs: 25 * 60_000, pollMs: 30_000 });
      assert.deepEqual([result.answer, result.runId], ['green', 7]);
    });
  });
});
