import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { conclusion, settled, waitForChecks } from './ci-wait.mjs';

const run = (name, status = 'completed', conclusionOf = 'success') => ({ name, status, conclusion: status === 'completed' ? conclusionOf : null });
const keys = (...runs) => runs.map((r) => `${r.name}:${r.status}`).sort();

describe('The CI waiter stops only once the head commit’s checks have settled', () => {
  const both = [run('a'), run('b')];
  const cases = [
    { situation: 'no check runs registered yet', runs: [], previous: [], head: 'abc', expected: false },
    { situation: 'every run complete, but the set differs from the previous poll', runs: both, previous: keys(run('a')), head: 'abc', expected: false },
    { situation: 'one run still queued or in progress', runs: [run('a'), run('b', 'in_progress')], previous: keys(run('a'), run('b', 'in_progress')), head: 'abc', expected: false },
    { situation: 'the pull request’s head is not yet the commit waited on', runs: both, previous: keys(...both), head: 'old', expected: false },
    { situation: 'the same complete set two polls running, head is the commit', runs: both, previous: keys(...both), head: 'abc', expected: true },
  ];
  for (const { situation, runs, previous, head, expected } of cases) {
    it(`${situation}: ${expected ? 'stops' : 'keeps waiting'}`, () => {
      assert.equal(settled({ runs, previous, head, sha: 'abc' }), expected);
    });
  }
  it('keeps waiting on the first poll, which has no previous set to match', () => {
    assert.equal(settled({ runs: both, previous: null, head: 'abc', sha: 'abc' }), false);
  });
});

describe('ci-end carries the first conclusion that is not success, neutral or skipped, else success', () => {
  const of = (...list) => conclusion(list.map((c) => ({ conclusion: c })));
  const cases = [
    { situation: 'all success', runs: ['success', 'success'], expected: 'success' },
    { situation: 'success, skipped and neutral', runs: ['success', 'skipped', 'neutral'], expected: 'success' },
    { situation: 'success then failure', runs: ['success', 'failure'], expected: 'failure' },
    { situation: 'cancelled then failure', runs: ['cancelled', 'failure'], expected: 'cancelled' },
  ];
  for (const { situation, runs, expected } of cases) {
    it(`${situation}: ${expected}`, () => assert.equal(of(...runs), expected));
  }
});

/** A waiter whose I/O is scripted; `polls` are the check-run sets each poll returns, the last repeating. */
function waiter({ pull = { mergeable_state: 'clean', head: { sha: 'abc' } }, polls = [[run('a')]], failBody = false } = {}) {
  const calls = [];
  let poll = 0;
  const io = {
    readPull: async () => pull,
    checkRuns: async () => polls[Math.min(poll++, polls.length - 1)],
    mark: async (words) => calls.push(`mark ${words.join(' ')}`),
    writeBody: async () => {
      calls.push('body');
      if (failBody) throw new Error('HTTP 500');
    },
    sleep: async () => {},
    log: (line) => calls.push(`log ${line}`),
  };
  return { io, calls };
}

describe('A conflicted pull request stops the waiter before ci-start, saying so', () => {
  const cases = [
    { situation: 'conflicted', state: 'dirty', refused: true },
    { situation: 'not yet computed (unknown)', state: 'unknown', refused: false },
    { situation: 'not yet computed (null)', state: null, refused: false },
    { situation: 'clean', state: 'clean', refused: false },
    { situation: 'blocked', state: 'blocked', refused: false },
    { situation: 'behind', state: 'behind', refused: false },
  ];
  for (const { situation, state, refused } of cases) {
    it(`${situation}: ${refused ? 'refused, nothing marked' : 'waits as normal'}`, async () => {
      const { io, calls } = waiter({ pull: { mergeable_state: state, head: { sha: 'abc' } } });
      const { code } = await waitForChecks({ io });
      assert.equal(calls.some((c) => c.startsWith('mark')), !refused);
      assert.equal(code, refused ? 1 : 0);
      if (refused) assert.match(calls.join('\n'), /Conflicted/);
    });
  }
});

describe('When the wait ends, the pull request body holds the record with that wait’s ci-end', () => {
  it('wait ends green: body written once, after ci-end', async () => {
    const { io, calls } = waiter();
    const { code } = await waitForChecks({ io });
    assert.equal(code, 0);
    const steps = calls.filter((c) => !c.startsWith('log'));
    assert.deepEqual(steps, ['mark ci-start', 'mark ci-end success', 'body']);
  });

  it('wait ends red: the same with the failing conclusion, and a non-zero exit', async () => {
    const { io, calls } = waiter({ polls: [[run('a', 'completed', 'failure')]] });
    const { code } = await waitForChecks({ io });
    assert.equal(code, 1);
    assert.deepEqual(calls.filter((c) => !c.startsWith('log')), ['mark ci-start', 'mark ci-end failure', 'body']);
  });

  it('the body write fails: ci-end is marked, the cause printed, the exit non-zero', async () => {
    const { io, calls } = waiter({ failBody: true });
    const { code } = await waitForChecks({ io });
    assert.equal(code, 2);
    assert.ok(calls.includes('mark ci-end success'));
    assert.match(calls.join('\n'), /body was not written: HTTP 500/);
  });

  it('run without recording: nothing marked, the body not written', async () => {
    const { io, calls } = waiter();
    const { code } = await waitForChecks({ io, record: false });
    assert.equal(code, 0);
    assert.deepEqual(calls.filter((c) => c.startsWith('mark') || c === 'body'), []);
  });

  it('retries a poll that cannot be read, then settles', async () => {
    const { io, calls } = waiter();
    let first = true;
    const read = io.checkRuns;
    io.checkRuns = async (sha) => {
      if (first) {
        first = false;
        throw new Error('network down');
      }
      return read(sha);
    };
    const { code } = await waitForChecks({ io });
    assert.equal(code, 0);
    assert.match(calls.join('\n'), /Could not read the checks \(network down\)/);
  });
});
