//
// The limit on a single test, held only for tests a change adds or edits.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { API_ON_CLOUDFLARE } from './test-shards.mjs';
import { judgeTests, limitsOf, overText, playwrightRecords, recordOf, testEnd, testStart, touchedLines, vitestRecords } from './test-times.mjs';

const LIMITS = limitsOf({ backendOrScreenTestSeconds: 1, browserTestSeconds: 15 });

const SOURCE = `import { describe, it } from 'vitest';

describe('Triage', () => {
  it('keeps what is written', () => {
    expect(1).toBe(1);
  });

  it.each([
    { a: 1 },
    { a: 2 },
  ])('adds $a', ({ a }) => {
    expect(a).toBeGreaterThan(0);
  });

  it('is one line', () => expect(1).toBe(1));

  it('ends at the call', async () => {
    await thing(
      1,
    );
  });
});
`;

const record = (over) => recordOf({ kind: 'vitest', suite: '@cockpit/web', file: 'a.test.ts', line: 4, name: 'Triage > keeps what is written', ms: 1500, ...over });
const diffOf = (...hunks) => hunks.map((h) => `@@ ${h} @@`).join('\n');

describe('where a test ends', () => {
  const lines = SOURCE.split('\n');

  it('is the first later line at the start’s indentation that closes the call', () => {
    assert.equal(testEnd(lines, 4), 6);
    assert.equal(testEnd(lines, 17), 21);
  });

  it('is the start for a test written on one line', () => {
    assert.equal(testEnd(lines, 15), 15);
  });

  it('never runs past the next test’s start', () => {
    assert.equal(testEnd(['  it(\'a\', () => {', '    x();', '  it(\'b\', () => {', '  });'], 1, 3), 2);
  });

  it('starts a table at its each line, not at the line the runner reports after its rows', () => {
    assert.equal(testStart(lines, 11), 8);
    assert.equal(testEnd(lines, 8, 15), 13);
    assert.equal(testStart(lines, 4), 4);
  });
});

describe('what a diff touches', () => {
  it('reads added, changed and removed lines on the new side', () => {
    assert.deepEqual(touchedLines(diffOf('-3,0 +4,2', '-9 +9', '-12,2 +11,0')), [
      { from: 4, to: 5 },
      { from: 9, to: 9 },
      { from: 11, to: 11, removed: true },
    ]);
  });
});

describe('a test over its limit', () => {
  const judge = (records, ...hunks) => judgeTests({ records, limits: LIMITS, source: () => SOURCE, diff: () => diffOf(...hunks) });

  it('fails when the change adds it', () => {
    const { over } = judge([record()], '-0,0 +4,3');
    assert.equal(over.length, 1);
    assert.match(overText(over), /a\.test\.ts › Triage > keeps what is written took 1\.5 s, over its limit of 1\.0 s/);
  });

  it('fails when the change edits a line inside it', () => {
    assert.equal(judge([record()], '-5 +5').over.length, 1);
  });

  it('fails when the change removes a line inside it', () => {
    assert.equal(judge([record()], '-5,1 +4,0').over.length, 1);
  });

  it('fails a table whose row was edited', () => {
    assert.equal(judge([record({ line: 11, name: 'Triage > adds 1' })], '-9 +9').over.length, 1);
  });

  it('passes a slow test the change did not touch, even one over its limit', () => {
    const { over, judged } = judge([record()], '-13 +13');
    assert.deepEqual(over, []);
    assert.equal(judged, 0);
  });

  it('passes a test under its limit that the change touches', () => {
    const { over, judged } = judge([record({ ms: 900 })], '-5 +5');
    assert.deepEqual(over, []);
    assert.equal(judged, 1);
  });

  it('leaves out the API’s run on Cloudflare’s simulation', () => {
    assert.deepEqual(judge([record({ suite: API_ON_CLOUDFLARE })], '-0,0 +4,3').over, []);
  });

  it('holds a browser test to 15 seconds', () => {
    const slow = recordOf({ kind: 'browser', file: 'tests/e2e/a.test.ts', line: 4, name: 'Triage > a rule > a test', ms: 16_000, project: 'phone' });
    const fine = { ...slow, ms: 14_000 };
    assert.equal(judge([slow], '-5 +5').over.length, 1);
    assert.deepEqual(judge([fine], '-5 +5').over, []);
    assert.match(overText(judge([slow], '-5 +5').over), /\(phone\) took 16\.0 s, over its limit of 15\.0 s/);
  });

  it('names a file it could not read and judges nothing there', () => {
    const result = judgeTests({ records: [record()], limits: LIMITS, source: () => null, diff: () => diffOf('-5 +5') });
    assert.deepEqual(result.skipped, ['a.test.ts']);
    assert.deepEqual(result.over, []);
  });
});

describe('the records of a run', () => {
  it('reads a Vitest suite’s timings, the area being the outer describe', () => {
    const [one] = vitestRecords('@cockpit/web', [{ file: 'a.test.ts', name: 'Triage > rule > case', duration: 12.4, line: 7 }]);
    assert.deepEqual(one, { kind: 'vitest', suite: '@cockpit/web', file: 'a.test.ts', line: 7, area: 'Triage', name: 'Triage > rule > case', ms: 12, project: null });
  });

  it('reads a Playwright report’s last result per project, leaving out skipped and set-aside tests', () => {
    const report = {
      suites: [
        {
          file: 'triage.test.ts',
          suites: [
            {
              title: 'Triage',
              specs: [
                { title: 'first', line: 9, tests: [{ projectName: 'desktop', status: 'expected', results: [{ status: 'failed', duration: 9000 }, { status: 'passed', duration: 2000 }] }, { projectName: 'phone', status: 'skipped', results: [{ status: 'skipped', duration: 0 }] }] },
              ],
            },
          ],
        },
      ],
    };
    assert.deepEqual(playwrightRecords(report), [
      { kind: 'browser', suite: null, file: 'tests/e2e/triage.test.ts', line: 9, area: 'Triage', name: 'Triage > first', ms: 2000, project: 'desktop' },
    ]);
  });
});
