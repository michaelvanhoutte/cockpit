//
// The ceiling as something that fails. Every case here is written against a
// listing shaped exactly as `playwright test --list --reporter=json` produces
// one - each spec repeated per project, which is the detail the count turns on.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { asReport, basicTestOf, reviewBasicTests, reviewTheTier, walksIn } from './e2e-ceilings.mjs';

const PROJECTS = ['desktop', 'phone'];

/**
 * A listing of one file, from `{ [area]: { [rule]: walkTitles } }`.
 *
 * Each spec is emitted once per project, as the runner lists it: the copies
 * share a file, a line and a title and differ only by id, which is what makes
 * them one test.
 */
function listing(file, areas) {
  let line = 0;
  return {
    suites: [
      {
        title: file,
        file,
        suites: Object.entries(areas).map(([area, rules]) => ({
          title: area,
          file,
          suites: Object.entries(rules).map(([rule, walks]) => ({
            title: rule,
            file,
            specs: walks.flatMap((title) => {
              line += 1;
              return PROJECTS.map((project) => ({
                title,
                file,
                line,
                column: 5,
                tests: [{ projectName: project }],
              }));
            }),
          })),
        })),
      },
    ],
  };
}

describe('the size of the browser tier is held per product area', () => {
  it('passes while every area is within its ceiling', () => {
    const review = reviewTheTier(
      listing('item-editing.test.ts', {
        'Item editing': { 'a form keeps what is written in it': ['keeps it', 'throws it away'] },
      }),
      { 'Item editing': 2 },
    );

    assert.equal(review.held, true);
    assert.deepEqual(asReport(review).problems, []);
    assert.equal(review.walks, 2);
  });

  it('fails a test added past the ceiling of its area, naming the area, its ceiling and its count', () => {
    const review = reviewTheTier(
      listing('item-editing.test.ts', {
        'Item editing': { 'a form keeps what is written in it': ['keeps it', 'throws it away', 'one too many'] },
      }),
      { 'Item editing': 2 },
    );

    assert.equal(review.held, false);
    assert.deepEqual(review.over, [{ area: 'Item editing', ceiling: 2, count: 3 }]);
    const [problem] = asReport(review).problems;
    assert.match(problem, /Item editing/);
    assert.match(problem, /ceiling of 2/);
    assert.match(problem, /3 tests/);
  });

  it('passes an area left under its ceiling, and reports the slack', () => {
    const review = reviewTheTier(
      listing('item-editing.test.ts', {
        'Item editing': { 'a form keeps what is written in it': ['keeps it'] },
      }),
      { 'Item editing': 3 },
    );

    assert.equal(review.held, true);
    assert.deepEqual(review.slack, [{ area: 'Item editing', ceiling: 3, count: 1 }]);
    assert.ok(
      asReport(review).lines.some((line) => /Item editing is 2 under its ceiling/.test(line)),
      'the slack is reported, so bringing the ceiling down is the obvious next move',
    );
  });

  it('fails a ceiling no test declares, rather than passing vacuously', () => {
    const review = reviewTheTier(
      listing('item-editing.test.ts', {
        'Item editing': { 'a form keeps what is written in it': ['keeps it'] },
      }),
      { 'Item editing': 1, Focus: 2 },
    );

    assert.equal(review.held, false);
    assert.deepEqual(review.empty, [{ area: 'Focus', ceiling: 2 }]);
    assert.match(asReport(review).problems.join('\n'), /Focus has a ceiling of 2 .* and no test declares it/);
  });

  it('fails a test whose outer describe is in no area, naming the test', () => {
    const review = reviewTheTier(
      listing('item-editing.test.ts', {
        'Item forms': { 'a form keeps what is written in it': ['keeps it'] },
      }),
      { 'Item editing': 1 },
    );

    assert.equal(review.held, false);
    assert.equal(review.unbudgeted.length, 1);
    const problems = asReport(review).problems.join('\n');
    assert.match(problems, /item-editing\.test\.ts › Item forms › a form keeps what is written in it › keeps it/);
    assert.match(problems, /"Item forms", which is not an area with a ceiling/);
  });

  it('counts a test once however many projects the runner runs it under', () => {
    const review = reviewTheTier(
      listing('item-editing.test.ts', {
        'Item editing': { 'a form keeps what is written in it': ['keeps it'] },
      }),
      { 'Item editing': 1 },
    );

    assert.equal(review.walks, 1);
    assert.equal(review.held, true);
  });

  it('counts a rule whose cases come from a table as the runner counts them, not as the source reads', () => {
    // `tests/e2e/triage.test.ts` writes one `test()` inside a `for`, and the
    // runner lists a test per row - at the same line and column, since the
    // call is written once. A count that read the source would say one.
    const file = 'triage.test.ts';
    const fromATable = ['swiping right, towards the picker', 'swiping left, towards dismissing'].flatMap(
      (title) =>
        PROJECTS.map((project) => ({ title, file, line: 148, column: 7, tests: [{ projectName: project }] })),
    );
    const walks = walksIn({
      suites: [
        {
          title: file,
          file,
          suites: [
            {
              title: 'Triage',
              file,
              suites: [
                { title: 'a thumb can read what letting go will do, before letting go', file, specs: fromATable },
              ],
            },
          ],
        },
      ],
    });

    assert.equal(walks.length, 2);
    assert.deepEqual(
      walks.map((walk) => walk.area),
      ['Triage', 'Triage'],
    );
  });

  it('counts no test from a setup file, which the runner lists beside the tests', () => {
    const file = 'support/sign-in.setup.ts';
    const setup = ['desktop sign-in', 'phone sign-in'].map((projectName) => ({
      title: 'sign in Michael',
      file,
      line: 19,
      column: 8,
      tests: [{ projectName }],
    }));
    const review = reviewTheTier(
      { suites: [{ title: file, file, specs: setup }, ...listing('triage.test.ts', { Triage: { 'a rule': ['a test'] } }).suites] },
      { Triage: 1 },
    );

    assert.equal(review.walks, 1);
    assert.deepEqual(review.unbudgeted, []);
    assert.equal(review.held, true);
  });
});

describe('the basic test of each area', () => {
  const walks = walksIn(listing('triage.test.ts', { Triage: { 'dismissing': ['leaves the inbox', 'comes back'] }, Capture: { 'a thought': ['is listed'] } }));
  const triage = 'triage.test.ts › Triage › dismissing › leaves the inbox';
  const capture = 'triage.test.ts › Capture › a thought › is listed';

  it('names each walk as the registry writes a basic test', () => {
    assert.equal(basicTestOf(walks[0]), triage);
  });

  it('holds where every area with browser tests names one that exists under it', () => {
    assert.deepEqual(reviewBasicTests(walks, { Triage: triage, Capture: capture }), []);
  });

  it('fails an area with browser tests that names none', () => {
    const problems = reviewBasicTests(walks, { Triage: triage });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Capture has browser tests and names no basicBrowserTest/);
    assert.match(reviewBasicTests(walks, { Triage: triage, Capture: '' })[0], /Capture has browser tests and names no/);
  });

  it('fails an area that names a test that does not exist, naming it, as a renamed test is', () => {
    const problems = reviewBasicTests(walks, { Triage: 'triage.test.ts › Triage › dismissing › was renamed', Capture: capture });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Triage names "triage\.test\.ts › Triage › dismissing › was renamed".*no browser test is called that/);
  });

  it('fails an area that names a test belonging to another area', () => {
    const problems = reviewBasicTests(walks, { Triage: capture, Capture: capture });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Triage names .*written under Capture/);
  });

  it('asks nothing of an area with no browser test, however it is registered', () => {
    assert.deepEqual(reviewBasicTests(walks, { Triage: triage, Capture: capture, 'Ahead of its code': undefined }), []);
  });
});
