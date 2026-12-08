//
// Unit tests for what the fan-in named `Test` answers for its runners
// (scripts/lib/test-verdict.mjs), the second rule of issue 2228.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { TEST_RUNNERS } from './test-shards.mjs';
import { runnerResults, testVerdict, unsettledRunners } from './test-verdict.mjs';

const all = (result) => Array.from({ length: TEST_RUNNERS }, (_, at) => ({ index: at + 1, result }));
const except = (index, result) => all('success').map((one) => (one.index === index ? { ...one, result } : one));

describe('The Test check answers for its runners', () => {
  it('is green where every runner passed', () => {
    assert.deepEqual(testVerdict({ results: all('success'), aggregate: 'success' }), { ok: true, message: `All ${TEST_RUNNERS} runners passed.` });
  });

  it('is red naming the runner that failed, whatever the aggregate says of it', () => {
    const verdict = testVerdict({ results: except(2, 'failure'), aggregate: 'failure' });
    assert.equal(verdict.ok, false);
    assert.equal(verdict.message, 'Runner 2 failed.');
  });

  it('is red naming the runner that was cancelled, and the one that ended any other way', () => {
    assert.equal(testVerdict({ results: except(3, 'cancelled'), aggregate: 'cancelled' }).message, 'Runner 3 was cancelled.');
    assert.equal(testVerdict({ results: except(1, 'timed_out'), aggregate: 'failure' }).message, 'Runner 1 ended timed_out.');
  });

  it('names every runner that did not pass, not the first alone', () => {
    const results = all('success').map((one) => ([1, 4].includes(one.index) ? { ...one, result: 'failure' } : one));
    assert.equal(testVerdict({ results, aggregate: 'failure' }).message, 'Runner 1 failed; runner 4 failed.');
  });

  it('is green on a documentation-only diff, where every runner skipped its steps and reports success or skipped', () => {
    assert.equal(testVerdict({ results: all('skipped'), aggregate: 'skipped' }).ok, true);
    assert.equal(testVerdict({ results: all('success'), aggregate: 'success' }).ok, true);
  });

  it('is red where a runner\'s result could not be read and nothing else says how it ended, never green on a partial list', () => {
    assert.equal(testVerdict({ results: all('success').slice(0, 3), aggregate: null }).message, 'Runner 4 has no result.');
    assert.equal(testVerdict({ results: null, aggregate: null }).ok, false);
    assert.equal(testVerdict({ results: except(2, 'in_progress'), aggregate: null }).message, 'Runner 2 ended in_progress.');
  });

  it('is red on a matrix that says it failed even where the jobs list read as all passed, saying what each read as', () => {
    const verdict = testVerdict({ results: all('success').slice(0, 3), aggregate: 'failure' });
    assert.equal(verdict.ok, false);
    assert.match(verdict.message, /^The runners ended failure; runner 1 read as success.*runner 4 read as missing\.$/);
    assert.equal(testVerdict({ results: null, aggregate: 'cancelled' }).message, 'The runners ended cancelled.');
  });

  it('leaves a runner the jobs list lags on to the matrix\'s own verdict where that passed', () => {
    assert.equal(testVerdict({ results: except(4, 'in_progress'), aggregate: 'success' }).ok, true);
    assert.equal(testVerdict({ results: null, aggregate: 'success' }).ok, true);
  });

  it('reads the runners off the run\'s jobs by their names and leaves the fan-in and every other job out', () => {
    const jobs = [
      { name: 'Test', conclusion: 'success', status: 'completed' },
      { name: 'Test (2)', conclusion: 'failure', status: 'completed' },
      { name: 'Test (1)', conclusion: null, status: 'in_progress' },
      { name: 'E2E (F3) (1)', conclusion: 'success', status: 'completed' },
      { name: 'Test Explorer', conclusion: 'success', status: 'completed' },
    ];
    assert.deepEqual(runnerResults(jobs), [{ index: 2, result: 'failure' }, { index: 1, result: 'in_progress' }]);
    assert.deepEqual(unsettledRunners(runnerResults(jobs)), [1, 3, 4]);
  });
});
