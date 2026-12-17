//
// Unit test over scripts/lib/dependency-search.mjs: the search for the packages
// that break CI in the nightly dependency fixes ("Find the package that breaks CI,
// leave it out and list it", issue 2421). CI is a function that says whether a set
// passes; nothing here is real.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MOST_ROUNDS, searchAtFault, worstTrials } from './dependency-search.mjs';

const units = (count) => Array.from({ length: count }, (_, index) => `u${String(index).padStart(2, '0')}`);

/** CI over a rule: `red` says whether a set fails; every call is recorded. */
function ci(red, { none = () => false } = {}) {
  const calls = [];
  const ask = async (set) => {
    calls.push(set);
    if (none(set, calls.length)) return { answer: 'none' };
    return { answer: red(set) ? 'red' : 'green', runUrl: `run-${calls.length}` };
  };
  return { ask, calls };
}

const faulty = (...ids) => (set) => ids.some((id) => set.includes(id));
const search = (all, rule, { budget = 100, options } = {}) => {
  const fake = ci(rule, options);
  return searchAtFault({ units: all, ci: fake.ask, budget, red: { runUrl: 'run-0' } }).then((found) => ({ ...found, calls: fake.calls }));
};

describe('Harness Monitor', () => {
  describe('the packages at fault are left out, and all the others still go in', () => {
    for (const row of [
      { situation: 'one package at fault among twenty', count: 20, bad: ['u07'], keep: 19 },
      { situation: 'two at fault, in different halves', count: 20, bad: ['u03', 'u16'], keep: 18 },
      { situation: 'two at fault next to each other', count: 20, bad: ['u03', 'u04'], keep: 18 },
      { situation: 'the first at fault', count: 8, bad: ['u00'], keep: 7 },
      { situation: 'the last at fault', count: 8, bad: ['u07'], keep: 7 },
    ]) {
      it(row.situation, async () => {
        const found = await search(units(row.count), faulty(...row.bad));
        assert.deepEqual(found.bad.map((entry) => entry.id), row.bad);
        assert.equal(found.keep.length, row.keep);
        assert.ok(found.keep.every((id) => !row.bad.includes(id)));
        assert.deepEqual(found.unsettled, []);
        assert.equal(found.proven, true);
        // What was kept is a set that was shown green, so the clean pull request has one clean round.
        assert.equal(faulty(...row.bad)(found.keep), false);
      });
    }

    it('every package at fault: nothing is kept and all are listed', async () => {
      const all = units(4);
      const found = await search(all, (set) => set.length > 0);
      assert.deepEqual(found.keep, []);
      assert.deepEqual(found.bad.map((entry) => entry.id), all);
    });

    it('one package in the set, and it is at fault: no second search', async () => {
      const found = await search(['u00'], faulty('u00'));
      assert.deepEqual(found.bad.map((entry) => entry.id), ['u00']);
      assert.equal(found.trials, 0);
    });

    it('two that fail only together: the later one is left out and what is kept is green', async () => {
      const found = await search(units(20), (set) => set.includes('u03') && set.includes('u15'));
      assert.deepEqual(found.bad.map((entry) => entry.id), ['u15']);
      assert.equal(found.keep.length, 19);
      assert.equal(found.proven, true);
    });

    it('links each package at fault to the run that showed it, not to another', async () => {
      const found = await search(units(4), faulty('u02'));
      const red = found.calls.findIndex((set) => faulty('u02')(set));
      assert.equal(found.bad[0].runUrl, `run-${red + 1}`);
    });
  });

  describe('a night’s rounds of CI are counted and cut', () => {
    it('one fault among twenty-one takes five rounds to find and one to check the rest, and never asks for what it knows', async () => {
      const found = await search(units(21), faulty('u13'));
      assert.equal(found.trials, 6);
      assert.equal(worstTrials(21, 1), 6);
      // The set that was shown red is never asked again.
      assert.ok(found.calls.every((set) => set.length < 21));
    });

    it('the rest after the last fault goes in unchecked where no round is left, and says so', async () => {
      const found = await search(units(21), faulty('u13'), { budget: 5 });
      assert.equal(found.stopped, null);
      assert.equal(found.proven, false);
      assert.equal(found.keep.length, 20);
      assert.deepEqual(found.unsettled, []);
    });

    it('rounds used up before the fault is found: what was shown good is kept, the rest is named unsettled', async () => {
      const all = units(8);
      const found = await search(all, faulty('u06'), { budget: 2 });
      assert.equal(found.stopped, 'rounds');
      assert.equal(found.trials, 2);
      assert.deepEqual(found.keep, ['u00', 'u01', 'u02', 'u03', 'u04', 'u05']);
      assert.deepEqual(found.unsettled, ['u06', 'u07']);
      assert.deepEqual(found.bad, []);
      assert.equal(found.proven, true);
    });

    it('two settled and two unsettled: the settled ones are kept for the clean set and the issue can name the two', async () => {
      const found = await search(units(4), faulty('u02'), { budget: 1 });
      assert.deepEqual(found.keep, ['u00', 'u01']);
      assert.deepEqual(found.unsettled, ['u02', 'u03']);
    });

    it('never uses more than the budget, whatever is at fault', async () => {
      for (const budget of [0, 1, 3, 5, 7]) {
        const found = await search(units(21), (set) => set.some((id) => ['u02', 'u09', 'u14', 'u20'].includes(id)), { budget });
        assert.ok(found.trials <= budget, `budget ${budget}, used ${found.trials}`);
      }
      assert.equal(MOST_ROUNDS, 8);
    });
  });

  describe('a round that gives no answer never blames a package', () => {
    for (const row of [
      { situation: 'the first round is cancelled', at: 1, keep: [], unsettled: units(8), bad: [] },
      { situation: 'the third round never ends', at: 3, keep: ['u00', 'u01', 'u02', 'u03', 'u04', 'u05'], unsettled: ['u06', 'u07'], bad: [] },
    ]) {
      it(row.situation, async () => {
        const found = await search(units(8), faulty('u06'), { options: { none: (_, count) => count === row.at } });
        assert.equal(found.stopped, 'no-answer');
        assert.deepEqual(found.bad.map((entry) => entry.id), row.bad);
        assert.deepEqual(found.keep, row.keep);
        assert.deepEqual(found.unsettled, row.unsettled);
      });
    }

    it('after a fault was found, no answer on the check of the rest leaves the rest unsettled and the fault listed', async () => {
      const found = await search(units(4), faulty('u01'), { options: { none: (set) => set.length === 3 } });
      assert.deepEqual(found.bad.map((entry) => entry.id), ['u01']);
      assert.deepEqual(found.keep, ['u00']);
      assert.deepEqual(found.unsettled, ['u02', 'u03']);
    });
  });
});
