import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { conclusion, newestRuns, settled, waitForChecks } from './ci-wait.mjs';

const run = (name, status = 'completed', conclusionOf = 'success') => ({ name, status, conclusion: status === 'completed' ? conclusionOf : null });
const keys = (...runs) => runs.map((r) => `${r.name}:${r.status}`).sort();

describe('The CI waiter stops only once the head commit’s checks have settled', () => {
  const both = [run('a'), run('b')];
  const cases = [
    { situation: 'no check runs registered yet', runs: [], previous: [], head: 'abc', expected: false },
    { situation: 'every run complete, but the set differs from the previous poll', runs: both, previous: keys(run('a')), head: 'abc', expected: false },
    { situation: 'only Reviews has run, and CI has not started', runs: [run('Reviews')], previous: keys(run('Reviews')), head: 'abc', expected: false },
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

/** A waiter whose I/O is scripted; `polls` are the check-run sets each poll returns, `pulls` the pull requests each read returns (the last repeating), both advancing per call. */
function waiter({ pull = { mergeable_state: 'clean', head: { sha: 'abc' } }, pulls = [pull], polls = [[run('a')]], failBody = false, writes = [] } = {}) {
  const calls = [];
  let poll = 0;
  let read = 0;
  let clock = 0;
  const io = {
    readPull: async () => pulls[Math.min(read++, pulls.length - 1)],
    checkRuns: async () => polls[Math.min(poll++, polls.length - 1)],
    mark: async (words) => calls.push(`mark ${words.join(' ')}`),
    writeBody: async () => {
      calls.push('body');
      if (failBody) throw new Error('HTTP 500');
      return writes.shift() ?? null;
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    log: (line) => calls.push(`log ${line}`),
  };
  return { io, calls };
}
const steps = (calls) => calls.filter((c) => !c.startsWith('log'));
const at = (sha, mergeable_state = 'clean') => ({ mergeable_state, head: { sha } });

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
      const { code } = await waitForChecks({ io, sha: 'abc' });
      assert.equal(calls.some((c) => c.startsWith('mark')), !refused);
      assert.equal(code, refused ? 1 : 0);
      if (refused) assert.match(calls.join('\n'), /Conflicted/);
    });
  }
});

describe('When the wait ends, the pull request body holds the record with that wait’s ci-end', () => {
  it('wait ends green: body written before the first poll, and again after ci-end', async () => {
    const { io, calls } = waiter();
    const { code } = await waitForChecks({ io, sha: 'abc' });
    assert.equal(code, 0);
    const steps = calls.filter((c) => !c.startsWith('log'));
    assert.deepEqual(steps, ['mark ci-start', 'body', 'mark ci-end success', 'body']);
  });

  it('wait ends red: the same with the failing conclusion, and a non-zero exit', async () => {
    const { io, calls } = waiter({ polls: [[run('a', 'completed', 'failure')]] });
    const { code } = await waitForChecks({ io, sha: 'abc' });
    assert.equal(code, 1);
    assert.deepEqual(calls.filter((c) => !c.startsWith('log')), ['mark ci-start', 'body', 'mark ci-end failure', 'body']);
  });

  it('the body write fails: ci-end is marked, the cause printed, the exit non-zero', async () => {
    const { io, calls } = waiter({ failBody: true });
    const { code } = await waitForChecks({ io, sha: 'abc' });
    assert.equal(code, 2);
    assert.ok(calls.includes('mark ci-end success'));
    assert.match(calls.join('\n'), /body was not written: HTTP 500/);
  });

  it('run without recording: nothing marked, the body not written', async () => {
    const { io, calls } = waiter();
    const { code } = await waitForChecks({ io, record: false, sha: 'abc' });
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
    const { code } = await waitForChecks({ io, sha: 'abc' });
    assert.equal(code, 0);
    assert.match(calls.join('\n'), /Could not read the checks \(network down\)/);
  });

  it('red checks exit 1 even when the body write also fails, and the failure is still printed', async () => {
    const { io, calls } = waiter({ polls: [[run('a', 'completed', 'failure')]], failBody: true });
    const { code } = await waitForChecks({ io, sha: 'abc' });
    assert.equal(code, 1);
    assert.match(calls.join('\n'), /body was not written/);
  });
});

describe('Of a check that ran more than once on a commit, only the newest result counts', () => {
  const one = (id, suite, name, conclusionOf) => ({ id, suite, ...run(name, 'completed', conclusionOf) });
  it('an older failed run beside a newer passed one: the passed one', () => {
    assert.deepEqual(newestRuns([one(9, 2, 'Reviews', 'success'), one(3, 1, 'Reviews', 'failure'), one(4, 5, 'Test', 'success')]).map(({ id }) => id), [9, 4]);
  });
  it('keeps every job that shares a name within one run', () => {
    assert.deepEqual(newestRuns([one(1, 1, 'Test', 'failure'), one(2, 1, 'Test', 'success')]).map(({ id }) => id), [1, 2]);
  });
});

describe('The waiter returns once Reviews has judged the last record written', () => {
  const [EARLIER, FIRST, BETWEEN, LAST, LATER] = ['10:00:00', '10:01:00', '10:02:00', '10:20:00', '10:20:04'].map((clock) => `2026-12-22T${clock}Z`);
  const reviews = (id, startedAt, conclusionOf = 'success', status = 'completed') => ({ id, suite: id, startedAt, ...run('Reviews', status, conclusionOf) });
  const ci = { id: 1, suite: 1, startedAt: EARLIER, ...run('Test') };

  it('passes over the failure from before the record was written', async () => {
    const stale = [ci, reviews(2, EARLIER, 'failure')];
    const { io, calls } = waiter({ writes: [FIRST], polls: [stale, stale, stale, [...stale, reviews(3, BETWEEN)]] });
    assert.deepEqual(await waitForChecks({ io, sha: 'abc' }), { code: 0, conclusion: 'success' });
    assert.ok(!calls.join('\n').includes('Reviews\tfailure'));
  });

  it('waits for the run the final write starts, and exits red where that one fails, naming it', async () => {
    const before = [ci, reviews(3, BETWEEN)];
    const { io, calls } = waiter({ writes: [FIRST, LAST], polls: [before, before, before, [...before, reviews(4, LATER, null, 'in_progress')], [...before, reviews(4, LATER, 'failure')]] });
    const { code } = await waitForChecks({ io, sha: 'abc' });
    assert.equal(code, 1);
    assert.match(calls.at(-1), /Reviews\tfailure, on the final record/);
  });

  it('gives up with exit 2 where that run never comes, and says to run it again', async () => {
    const { io, calls } = waiter({ writes: [FIRST, LAST], polls: [[ci, reviews(3, BETWEEN)]] });
    const { code } = await waitForChecks({ io, sha: 'abc' });
    assert.equal(code, 2);
    assert.match(calls.at(-1), /Reviews had not judged the final record/);
  });

  it('does not wait for it on a commit that has no such check', async () => {
    const { io } = waiter({ writes: [FIRST, LAST], polls: [[ci]] });
    assert.equal((await waitForChecks({ io, sha: 'abc' })).code, 0);
  });

  it('Reviews fails: exits red, naming it', async () => {
    const { io, calls } = waiter({ writes: [FIRST], polls: [[ci, reviews(3, BETWEEN, 'failure')]] });
    assert.equal((await waitForChecks({ io, sha: 'abc' })).code, 1);
    assert.ok(calls.includes('log Reviews\tfailure'));
  });
});

describe('The waiter does not wait for a person', () => {
  const job = (name, id, suite, status, conclusionOf) => ({ ...run(name, status, conclusionOf), id, suite, url: `https://github.com/o/r/actions/runs/${suite}/job/${id}` });
  const ci = job('Test', 1, 10);
  const asking = [job('What needs approval', 5, 20), job('Ask the engineer', 6, 20, 'waiting')];

  it('only the approval left: exits 3 with the link as its last line, the record closed as a success', async () => {
    const { io, calls } = waiter({ polls: [[ci, ...asking]] });
    assert.deepEqual(await waitForChecks({ io, sha: 'abc' }), { code: 3, conclusion: 'success' });
    assert.ok(calls.includes('mark ci-end success'));
    assert.match(calls.at(-1), /Waiting for the engineer.* https:\/\/github\.com\/o\/r\/actions\/runs\/20$/);
  });
  it('a failing check beside it: exits red, and asks nobody', async () => {
    const { io, calls } = waiter({ polls: [[job('Test', 1, 10, 'completed', 'failure'), ...asking]] });
    assert.deepEqual(await waitForChecks({ io, sha: 'abc' }), { code: 1, conclusion: 'failure' });
    assert.ok(!calls.join('\n').includes('Waiting for the engineer'));
  });
  it('CI still running beside it: keeps waiting', async () => {
    const { io } = waiter({ polls: [[job('Test', 1, 10, 'in_progress'), ...asking]] });
    assert.equal((await waitForChecks({ io, sha: 'abc', limitMs: 60_000 })).conclusion, 'timed_out');
  });
  it('the body not written: exits 2, as for a green wait', async () => {
    const { io } = waiter({ polls: [[ci, ...asking]], failBody: true });
    assert.equal((await waitForChecks({ io, sha: 'abc' })).code, 2);
  });
  it('the refusal from when it was a draft does not count once the engineer is asked', async () => {
    const draft = [job('What needs approval', 2, 15), job('Ask the engineer', 3, 15, 'completed', 'skipped'), job('Engineer approval', 4, 15, 'completed', 'failure')];
    const { io } = waiter({ polls: [[ci, ...draft, ...asking]] });
    assert.equal((await waitForChecks({ io, sha: 'abc' })).code, 3);
  });
  it('approved: green, and rejected: red', async () => {
    const ended = (conclusionOf) => [ci, asking[0], job('Ask the engineer', 6, 20, 'completed', conclusionOf), job('Engineer approval', 7, 20, 'completed', conclusionOf)];
    assert.equal((await waitForChecks({ io: waiter({ polls: [ended('success')] }).io, sha: 'abc' })).code, 0);
    assert.equal((await waitForChecks({ io: waiter({ polls: [ended('failure')] }).io, sha: 'abc' })).code, 1);
  });
  it('on a conflicted pull request it still says so, since CI never started', async () => {
    const { io, calls } = waiter({ pulls: [at('abc', 'unknown'), at('abc', 'unknown'), at('abc', 'dirty')], polls: [asking] });
    assert.equal((await waitForChecks({ io, sha: 'abc' })).code, 1);
    assert.match(calls.join('\n'), /Conflicted/);
  });
});

describe('The waiter waits on the commit just pushed', () => {
  it('keeps waiting while the pull request’s head is still the previous commit, then settles on the pushed one', async () => {
    const { io, calls } = waiter({ pulls: [at('old'), at('old'), at('old'), at('new')], polls: [[run('a')]] });
    const { code } = await waitForChecks({ io, sha: 'new' });
    assert.equal(code, 0);
    assert.deepEqual(steps(calls), ['mark ci-start', 'body', 'mark ci-end success', 'body']);
  });

  it('a head that is neither the old nor the awaited commit (a later push) ends the wait with exit 2, marking no ci-end and writing no body', async () => {
    const { io, calls } = waiter({ pulls: [at('old'), at('later')] });
    const { code } = await waitForChecks({ io, sha: 'new' });
    assert.equal(code, 2);
    assert.deepEqual(steps(calls), ['mark ci-start', 'body']);
    assert.match(calls.join('\n'), /a later push/);
  });
});

describe('A conflict that GitHub computes after the push, and a wait that never ends', () => {
  it('unknown at first, dirty on a later poll while no runs exist: refused with exit 1 and a closed ci-start', async () => {
    const { io, calls } = waiter({ pulls: [at('abc', 'unknown'), at('abc', 'unknown'), at('abc', 'dirty')], polls: [[]] });
    const { code } = await waitForChecks({ io, sha: 'abc' });
    assert.equal(code, 1);
    assert.deepEqual(steps(calls), ['mark ci-start', 'body', 'mark ci-end cancelled', 'body']);
    assert.match(calls.join('\n'), /Conflicted/);
  });

  it('dirty on a later poll while only Reviews has run: refused with exit 1, never green', async () => {
    const { io, calls } = waiter({ pulls: [at('abc', 'unknown'), at('abc', 'unknown'), at('abc', 'unknown'), at('abc', 'dirty')], polls: [[run('Reviews')]] });
    assert.deepEqual(await waitForChecks({ io, sha: 'abc' }).then(({ code, conclusion: ended }) => ({ code, ended })), { code: 1, ended: 'cancelled' });
    assert.match(calls.join('\n'), /Conflicted/);
  });

  it('checks that never settle end with timed_out and exit 2 at the time limit', async () => {
    const { io, calls } = waiter({ polls: [[run('a', 'in_progress')]] });
    const { code } = await waitForChecks({ io, sha: 'abc', limitMs: 5 * 60_000 });
    assert.equal(code, 2);
    assert.deepEqual(steps(calls), ['mark ci-start', 'body', 'mark ci-end timed_out', 'body']);
  });

  it('polls that stay unreadable end with cancelled and exit 2, not a dangling ci-start', async () => {
    const { io, calls } = waiter();
    io.checkRuns = async () => {
      throw new Error('network down');
    };
    const { code } = await waitForChecks({ io, sha: 'abc' });
    assert.equal(code, 2);
    assert.deepEqual(steps(calls), ['mark ci-start', 'body', 'mark ci-end cancelled', 'body']);
  });

  it('dirty on the old head just after a push does not refuse, at the first read or in the loop', async () => {
    const { io, calls } = waiter({ pulls: [at('old', 'dirty'), at('old', 'dirty'), at('new', 'clean')], polls: [[run('a')]] });
    const { code } = await waitForChecks({ io, sha: 'new' });
    assert.equal(code, 0);
    assert.ok(!calls.join('\n').includes('Conflicted'));
  });

  it('dirty on the awaited head is a conflict at the first read', async () => {
    const { io, calls } = waiter({ pulls: [at('new', 'dirty')] });
    const { code } = await waitForChecks({ io, sha: 'new' });
    assert.equal(code, 1);
    assert.deepEqual(steps(calls), []);
  });

  it('the timed-out and unreadable exits print the last poll’s checks, so the unfinished one shows', async () => {
    const { io, calls } = waiter({ polls: [[run('a'), run('slow', 'in_progress')]] });
    await waitForChecks({ io, sha: 'abc', limitMs: 60_000 });
    assert.match(calls.join('\n'), /log slow\tin_progress/);
  });

  it('a refused ci-end mark still prints the checks, writes the body, and keeps the checks’ exit', async () => {
    const { io, calls } = waiter({ polls: [[run('a', 'completed', 'failure')]] });
    const mark = io.mark;
    io.mark = async (words) => {
      if (words[0] === 'ci-end') throw new Error('needs a ci-start');
      return mark(words);
    };
    const { code } = await waitForChecks({ io, sha: 'abc' });
    assert.equal(code, 1);
    assert.ok(calls.includes('body'));
    assert.match(calls.join('\n'), /ci-end failure was not recorded/);
    assert.match(calls.join('\n'), /log a\tfailure/);
  });

  it('the first read failing marks nothing', async () => {
    const { io, calls } = waiter();
    io.readPull = async () => {
      throw new Error('boom');
    };
    await assert.rejects(waitForChecks({ io, sha: 'abc' }), /boom/);
    assert.deepEqual(steps(calls), []);
  });
});
