//
// Unit test over scripts/lib/red-main.mjs: what a red run of CI on `main` names
// in its summary ("Tests: main's full run is cancelled by the next merge and goes
// red when a report cannot be published: let it always finish, and publish
// separately", issue 2353). Runs, commits, jobs and records are handed in as the API gives them.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { failedJobs, lastGreenRun, mergesSince, namedTests, renderRedMain } from './red-main.mjs';

const run = (number, conclusion, extra = {}) => ({ run_number: number, conclusion, event: 'push', head_branch: 'main', head_sha: `${number}`.padStart(7, '0') + 'a'.repeat(33), ...extra });
const commit = (sha, title, pulls) => ({ sha: sha.padEnd(40, '0'), message: `${title}\n\nbody`, pulls });
const pull = (number, title) => ({ number, title });
const failure = { file: 'apps/api/tests/unit/triage.test.ts', name: 'Triage > a dismissed item leaves the lists', project: null, error: 'expected 1 to be 0' };

/** What the job summary says, for a run that failed and the runs and commits the API listed. */
function summaryFor({ current = run(10, 'failure'), runs = [], commits = [], jobs = [], records = [] }) {
  const green = lastGreenRun(runs, current);
  return renderRedMain({
    run: current,
    baseline: green ? { run: green } : { none: true, read: runs.length },
    merges: green ? mergesSince(commits) : null,
    jobs: failedJobs(jobs),
    tests: namedTests(records),
  });
}

describe('Harness Monitor', () => {
  describe('a red run on main names what could have broken it', () => {
    it('names the one pull request merged since the last green run and the failed tests', () => {
      const text = summaryFor({
        runs: [run(9, 'success')],
        commits: [commit('abc1234', 'Add the thing (#2350)', [pull(2350, 'Add the thing')])],
        records: [{ failedTests: [failure], failedTestsMore: 0 }],
      });
      assert.match(text, /- #2350 Add the thing \(abc1234\)/);
      assert.match(text, /Triage > a dismissed item leaves the lists: expected 1 to be 0/);
      assert.match(text, /last green run before it is run 9/);
    });

    it('names all three pull requests when the two runs before it were red or cancelled', () => {
      const text = summaryFor({
        runs: [run(9, 'cancelled'), run(8, 'failure'), run(7, 'success'), run(6, 'success')],
        commits: [commit('aaa1111', 'One (#1)', [pull(1, 'One')]), commit('bbb2222', 'Two (#2)', [pull(2, 'Two')]), commit('ccc3333', 'Three (#3)', [pull(3, 'Three')])],
      });
      assert.match(text, /Merged since the last green run \(3\)/);
      for (const number of [1, 2, 3]) assert.match(text, new RegExp(`- #${number} `));
      assert.match(text, /last green run before it is run 7/);
    });

    it('names a commit that has no pull request by the commit', () => {
      const text = summaryFor({ runs: [run(9, 'success')], commits: [commit('fed9876', 'Fix a typo directly', [])] });
      assert.match(text, /- Commit fed9876 Fix a typo directly \(no pull request\)/);
    });

    it('says a pull request could not be read instead of calling the commit one without', () => {
      const text = summaryFor({ runs: [run(9, 'success')], commits: [commit('fed9876', 'Add the thing (#7)', null)] });
      assert.match(text, /- Commit fed9876 Add the thing \(#7\) \(its pull request could not be read\)/);
    });

    it('names a pull request once when several of its commits came in', () => {
      const text = summaryFor({ runs: [run(9, 'success')], commits: [commit('a1', 'x', [pull(5, 'Five')]), commit('a2', 'y', [pull(5, 'Five')])] });
      assert.equal(text.match(/- #5 /g).length, 1);
    });

    it('says so when no green run can be found, and still names what failed', () => {
      const text = summaryFor({
        runs: [run(9, 'failure'), run(8, 'cancelled')],
        jobs: [{ name: 'Checks', conclusion: 'failure', steps: [{ name: 'Typecheck', conclusion: 'failure' }] }],
      });
      assert.match(text, /No earlier green run of CI on main could be found/);
      assert.doesNotMatch(text, /Merged since/);
      assert.match(text, /- Checks, at the step "Typecheck"/);
    });

    it('says so when the green run could not be read, and does not guess one', () => {
      const text = renderRedMain({ run: run(10, 'failure'), baseline: { error: 'HTTP 403' }, merges: null, jobs: [], tests: namedTests([]) });
      assert.match(text, /could not be found \(HTTP 403\)/);
      assert.doesNotMatch(text, /Merged since/);
    });

    it('says the commits could not be listed instead of naming none', () => {
      const text = renderRedMain({ run: run(10, 'failure'), baseline: { run: run(9, 'success') }, merges: null, mergesNote: 'The commits between the two runs could not be listed (HTTP 404).', jobs: [], tests: namedTests([]) });
      assert.match(text, /could not be listed \(HTTP 404\)/);
      assert.doesNotMatch(text, /Merged since/);
    });

    it('names the failed job and step where no test failed', () => {
      const text = summaryFor({
        runs: [run(9, 'success')],
        jobs: [
          { name: 'Test (2)', conclusion: 'timed_out', steps: [{ name: 'Run the tests', conclusion: 'cancelled' }] },
          { name: 'Checks', conclusion: 'failure', steps: [{ name: 'Lint', conclusion: 'failure' }] },
          { name: 'Widget', conclusion: 'success', steps: [] },
        ],
      });
      assert.match(text, /No failed test was recorded/);
      assert.match(text, /- Checks, at the step "Lint"/);
      assert.match(text, /- Test \(2\) \(timed out\)/);
      assert.doesNotMatch(text, /Widget/);
    });

    it('counts the failed tests it does not name', () => {
      const text = summaryFor({ runs: [run(9, 'success')], records: [{ failedTests: [failure], failedTestsMore: 4 }] });
      assert.match(text, /- and 4 more/);
    });
  });

  describe('the last green run is the newest older one, never a newer green', () => {
    it('takes the green older than a re-run of an old commit, not the green after it', () => {
      const green = lastGreenRun([run(12, 'success'), run(11, 'failure'), run(8, 'success'), run(7, 'success')], run(10, 'failure'));
      assert.equal(green.run_number, 8);
    });

    it('takes no run that is not a push to main, and none that is not green', () => {
      const runs = [run(9, 'success', { event: 'pull_request' }), run(8, 'success', { head_branch: 'feature' }), run(7, 'cancelled'), run(6, 'skipped'), run(5, null)];
      assert.equal(lastGreenRun(runs, run(10, 'failure')), null);
    });
  });
});
