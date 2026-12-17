//
// The merge check's limit on test time, row by row of the issue's table.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LIMIT_FILE, REFUSED, changesApp, checkTestTime, engineerDecision, lowersLine, newestSpeedUp, parseLimit, raisesLimit, testTimeFromMonitor, whatGrew } from './test-time-limit.mjs';

const MIN = 60_000;
const LIMIT = { typicalMinutes: 10, maximumMinutes: 10, rounds: 10, countFrom: '2026-12-17T08:28:37Z', backendOrScreenTestSeconds: 1, browserTestSeconds: 15 };
const text = (over = {}) => JSON.stringify({ $comment: 'x', ...LIMIT, ...over });

/** The figures of ten rounds: their middle value and slowest but one, in minutes. */
const figures = (middle, slowest, over = {}) => ({ counted: 10, middleMs: middle * MIN, slowestButOneMs: slowest * MIN, oldestPushedAt: '2026-12-18T09:00:00Z', lastUnder: '2026-12-17T20:00:00Z', ...over });
const FEATURE = ['apps/api/src/accounts/call-window.ts', 'apps/api/tests/a.test.ts'];

const check = (over = {}) =>
  checkTestTime({
    body: () => '',
    changedPaths: () => FEATURE,
    limitAt: () => text(),
    answer: async () => figures(5, 6),
    closedPulls: async () => [],
    whatGrew: async () => ({ tests: [{ name: 'a.test.ts › Triage > slow', increase: 4000 }], area: { name: 'Triage', increase: 9000 } }),
    ...over,
  });

describe('a feature is not merged while test time is over the limit', () => {
  it('goes on when the middle value and all but one round are within the limit', async () => {
    const result = await check({ answer: async () => figures(5, 9.9) });
    assert.deepEqual([result.pass, result.exit], [true, 0]);
    assert.match(result.message, /within its limit: typical test round 5\.0 min of 10, slowest but one 9\.9 min of 10/);
  });

  it('refuses a feature when the middle value is over, naming what grew and what to do', async () => {
    const result = await check({ answer: async () => figures(10.5, 6) });
    assert.deepEqual([result.pass, result.exit], [false, REFUSED]);
    assert.match(result.message, /typical test round 10\.5 min of 10/);
    assert.match(result.message, /a\.test\.ts › Triage > slow: 4\.0 s more/);
    assert.match(result.message, /area that grew most: Triage/);
    assert.match(result.message, /Adding runners does not count/);
    assert.match(result.message, /even one that changes only tests/);
    assert.match(result.message, /Only the engineer raises the limit/);
  });

  it('goes on when this pull request lowers the test time', async () => {
    const result = await check({ answer: async () => figures(10.5, 6), body: () => '- Lowers test time: 10.5 to 8 min, removed 12 repeated tests' });
    assert.deepEqual([result.pass, result.exit], [true, 0]);
    assert.match(result.message, /lowers it/);
  });

  it('does not take a placeholder for a pull request that lowers the time', async () => {
    const result = await check({ answer: async () => figures(10.5, 6), body: () => 'Lowers test time: <from> to <to>, <how>' });
    assert.equal(result.exit, REFUSED);
  });

  it('goes on for one round of 14 minutes among rounds of 5', async () => {
    const result = await check({ answer: async () => figures(5, 5) });
    assert.equal(result.exit, 0);
  });

  it('refuses a feature when two rounds are over the maximum', async () => {
    const result = await check({ answer: async () => figures(5, 11) });
    assert.equal(result.exit, REFUSED);
  });

  it('goes on, saying it was not checked, with fewer than ten rounds', async () => {
    const result = await check({ answer: async () => figures(5, 5, { counted: 9, middleMs: null, slowestButOneMs: null }) });
    assert.deepEqual([result.pass, result.exit], [true, 0]);
    assert.match(result.message, /not checked: 9 of 10 rounds/);
  });

  it('goes on, saying it was not checked, with no answer', async () => {
    for (const answer of [async () => null, async () => { throw new Error('the Harness Monitor did not answer'); }]) {
      const result = await check({ answer });
      assert.equal(result.exit, 0);
      assert.match(result.message, /not checked/);
    }
  });

  it('goes on for a pull request that changes no app code, tests and the Harness Monitor included', async () => {
    for (const changed of [['apps/api/tests/a.test.ts', 'docs/x.md'], ['apps/harness-monitor/src/test-time.ts'], ['packages/shared/src/x.test.ts']]) {
      const result = await check({ answer: async () => figures(12, 12), changedPaths: () => changed });
      assert.equal(result.exit, 0, changed.join());
    }
  });

  it('says what could not be read about what grew, and still refuses', async () => {
    const result = await check({ answer: async () => figures(12, 12), whatGrew: async () => { throw new Error('no artifact for that run'); } });
    assert.equal(result.exit, REFUSED);
    assert.match(result.message, /What grew could not be read \(no artifact for that run\)/);
  });
});

describe('features go on once the change that made the tests faster has merged', () => {
  const over = { answer: async () => figures(12, 12) };
  const speedUp = (over2) => ({ number: 7, title: 'Faster tests', merged_at: '2026-12-19T10:00:00Z', body: 'Lowers test time: 12 to 8 min, removed repeats', ...over2 });

  it('goes on when one merged after the oldest of the ten rounds was pushed, naming it', async () => {
    const result = await check({ ...over, closedPulls: async () => [speedUp()] });
    assert.deepEqual([result.pass, result.exit], [true, 0]);
    assert.match(result.message, /#7 \(Faster tests\) lowered it/);
    assert.match(result.message, /checked again once 10 rounds have started since #7/);
  });

  it('refuses when the newest one merged before the oldest round was pushed', async () => {
    const result = await check({ ...over, closedPulls: async () => [speedUp({ merged_at: '2026-12-18T08:59:00Z' })] });
    assert.equal(result.exit, REFUSED);
  });

  it('refuses when there is none', async () => {
    assert.equal((await check({ ...over, closedPulls: async () => [{ number: 1, title: 'x', merged_at: '2026-12-19T10:00:00Z', body: 'nothing' }] })).exit, REFUSED);
  });

  it('is not released by a placeholder line or by a pull request closed without merging', async () => {
    const closed = [speedUp({ body: 'Lowers test time: <from> to <to>, <how>' }), speedUp({ number: 8, merged_at: null })];
    assert.equal(newestSpeedUp(closed), null);
    assert.equal((await check({ ...over, closedPulls: async () => closed })).exit, REFUSED);
  });

  it('is exit 2, never a silent pass, where the list cannot be read', async () => {
    const result = await check({ ...over, closedPulls: async () => { throw new Error('gh failed'); } });
    assert.deepEqual([result.pass, result.exit], [false, 2]);
    assert.match(result.message, /Could not check the test time limit/);
  });

  it('asks nothing of the list where the pull request would not be refused anyway', async () => {
    const result = await check({ answer: async () => figures(5, 5), closedPulls: async () => { throw new Error('not asked'); } });
    assert.equal(result.exit, 0);
  });
});

describe('raising the limit without the engineer’s decision quoted is refused; lowering it is not', () => {
  const changing = (before, after, body = '', answer = async () => null) =>
    check({ changedPaths: () => [LIMIT_FILE], limitAt: (where) => (where === 'main' ? before : after), body: () => body, answer });

  it('refuses a higher time whatever the Monitor answers', async () => {
    for (const higher of [{ typicalMinutes: 11 }, { maximumMinutes: 11 }, { backendOrScreenTestSeconds: 2 }, { browserTestSeconds: 20 }]) {
      const result = await changing(text(), text(higher));
      assert.equal(result.exit, REFUSED, JSON.stringify(higher));
      assert.match(result.message, /does not quote the engineer's decision/);
    }
  });

  it('refuses a later start, a different number of rounds, and the file added, removed or unreadable', async () => {
    assert.equal((await changing(text(), text({ countFrom: '2026-12-18T00:00:00Z' }))).exit, REFUSED);
    assert.equal((await changing(text(), text({ rounds: 9 }))).exit, REFUSED);
    assert.equal((await changing(null, text())).exit, REFUSED);
    assert.equal((await changing(text(), null)).exit, REFUSED);
    assert.equal((await changing(text(), '{ not json')).exit, REFUSED);
  });

  it('lets a lower limit, or an earlier start, through', async () => {
    assert.equal((await changing(text(), text({ typicalMinutes: 8, browserTestSeconds: 10, countFrom: '2026-12-10T00:00:00Z' }))).exit, 0);
  });

  it('lets a raise through that quotes the engineer, straight or curly, and says so', async () => {
    for (const line of [`Engineer's decision on the test time limit: "12 minutes is fine for now"`, `- **Engineer’s decision on the test time limit:** “12 minutes is fine for now”`]) {
      const result = await changing(text(), text({ typicalMinutes: 12 }), line);
      assert.equal(result.exit, 0, line);
      assert.match(result.message, /raised here, and the body quotes the engineer: "12 minutes is fine for now"/);
    }
  });

  it('refuses a raise whose quote is empty or a placeholder', async () => {
    for (const line of [`Engineer's decision on the test time limit: ""`, `Engineer's decision on the test time limit: "<their words>"`, `Engineer's decision on the test time limit: 12 minutes`]) {
      assert.equal((await changing(text(), text({ typicalMinutes: 12 }), line)).exit, REFUSED, line);
    }
  });

  it('checks the figures against the limit the pull request brings', async () => {
    const result = await changing(text(), text({ typicalMinutes: 12, maximumMinutes: 12 }), `Engineer's decision on the test time limit: "ok"`, async () => figures(11, 11));
    assert.match(result.message, /within its limit: typical test round 11\.0 min of 12/);
  });
});

describe('what the body says', () => {
  it('reads the lowers line with a bullet or bold, and rejects an empty or placeholder one', () => {
    assert.deepEqual(lowersLine('Intro\n* **Lowers test time:** 11 min to 8 min, joined 10 tests'), { from: '11 min', to: '8 min', how: 'joined 10 tests' });
    assert.equal(lowersLine('Lowers test time:'), null);
    assert.equal(lowersLine('Lowers test time: faster'), null);
    assert.equal(lowersLine('Lowers test time: 11 to 8, <how>'), null);
  });

  it('reads the engineer’s words only inside quotes', () => {
    assert.equal(engineerDecision(`Engineer's decision on the test time limit: "go"`), 'go');
    assert.equal(engineerDecision('no such line'), null);
  });
});

describe('what a pull request changes', () => {
  it('is the app where a path is under apps or packages and is not a test or the Harness Monitor', () => {
    assert.equal(changesApp(['apps/web/src/a.tsx']), true);
    assert.equal(changesApp(['packages/shared/src/a.ts']), true);
    assert.equal(changesApp(['apps/web/tests/unit/a.test.tsx', 'tests/e2e/x.test.ts', 'scripts/a.mjs', 'docs/a.md', 'apps/harness-monitor/src/a.ts']), false);
    assert.equal(changesApp(['packages/connectors/gmail/tests/unit/world.ts']), false);
  });
});

describe('the limit file', () => {
  it('is read, or null where it is not a limit', () => {
    assert.equal(parseLimit(text()).rounds, 10);
    assert.equal(parseLimit('{}'), null);
  });

  it('is not raised by the same numbers', () => {
    assert.equal(raisesLimit(text(), text()), false);
  });
});

describe('what grew', () => {
  const rec = (name, ms, area = 'Triage', file = 'a.test.ts') => ({ file, name, ms, area });

  it('names the five tests whose time grew most, a new one in full, and the area that grew most', () => {
    const before = [rec('Triage > a', 1000), rec('Triage > b', 1000), rec('Capture > c', 3000, 'Capture')];
    const after = [rec('Triage > a', 1500), rec('Triage > b', 4000), rec('Triage > new', 2000), rec('Capture > c', 3000, 'Capture'), ...[1, 2, 3, 4].map((n) => rec(`Triage > t${n}`, n * 100))];
    const grew = whatGrew(before, after);

    assert.deepEqual(grew.tests.map((t) => [t.name, t.increase]), [['a.test.ts › Triage > b', 3000], ['a.test.ts › Triage > new', 2000], ['a.test.ts › Triage > a', 500], ['a.test.ts › Triage > t4', 400], ['a.test.ts › Triage > t3', 300]]);
    assert.deepEqual(grew.area, { name: 'Triage', increase: 6500 });
  });

  it('adds up a browser test’s two devices', () => {
    const grew = whatGrew([rec('Triage > a', 1000)], [rec('Triage > a', 1000), rec('Triage > a', 3000)]);
    assert.equal(grew.tests[0].increase, 3000);
  });

  it('names no area where nothing grew', () => {
    assert.deepEqual(whatGrew([rec('Triage > a', 1000)], [rec('Triage > a', 500)]), { tests: [], area: null });
  });
});

describe('asking the Harness Monitor', () => {
  const reply = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });

  it('reads the test time of its answer', async () => {
    assert.deepEqual(await testTimeFromMonitor('https://monitor.test/', reply(200, { testTime: { counted: 3 } })), { counted: 3 });
  });

  it('gives null for an answer without one, and says why where there was none', async () => {
    assert.equal(await testTimeFromMonitor('https://monitor.test', reply(200, {})), null);
    await assert.rejects(testTimeFromMonitor('https://monitor.test', reply(503, {})), /answered 503/);
    await assert.rejects(testTimeFromMonitor('https://monitor.test', async () => { throw new Error('refused'); }), /gave no answer/);
  });
});
