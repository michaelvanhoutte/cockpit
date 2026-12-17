//
// What the browser tier holds, written against a listing shaped exactly as
// `playwright test --list --reporter=json` produces one: each spec repeated
// per project, which is the detail the count turns on.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { basicTestOf, reviewBasicTests, walksIn } from './e2e-listing.mjs';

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

describe('the tests the runner lists', () => {
  it('counts a test once however many projects the runner runs it under', () => {
    const walks = walksIn(listing('item-editing.test.ts', { 'Item editing': { 'a form keeps what is written in it': ['keeps it'] } }));

    assert.equal(walks.length, 1);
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
    const walks = walksIn({ suites: [{ title: file, file, specs: setup }, ...listing('triage.test.ts', { Triage: { 'a rule': ['a test'] } }).suites] });

    assert.equal(walks.length, 1);
  });
});

describe('the basic test of each area', () => {
  const walks = walksIn(listing('triage.test.ts', { Triage: { 'dismissing': ['leaves the inbox', 'comes back'] }, Capture: { 'a thought': ['is listed'] } }));
  const triage = 'triage.test.ts › Triage › dismissing › leaves the inbox';
  const capture = 'triage.test.ts › Capture › a thought › is listed';
  const AREAS = ['Triage', 'Capture', 'Ahead of its code'];

  it('names each walk as the registry writes a basic test', () => {
    assert.equal(basicTestOf(walks[0]), triage);
  });

  it('holds where every area with browser tests names one that exists under it', () => {
    assert.deepEqual(reviewBasicTests(walks, { Triage: triage, Capture: capture }, AREAS), []);
  });

  it('fails an area with browser tests that names none', () => {
    const problems = reviewBasicTests(walks, { Triage: triage }, AREAS);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Capture has browser tests and names no basicBrowserTest/);
    assert.match(reviewBasicTests(walks, { Triage: triage, Capture: '' }, AREAS)[0], /Capture has browser tests and names no/);
  });

  it('fails an area that names a test that does not exist, naming it, as a renamed test is', () => {
    const problems = reviewBasicTests(walks, { Triage: 'triage.test.ts › Triage › dismissing › was renamed', Capture: capture }, AREAS);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Triage names "triage\.test\.ts › Triage › dismissing › was renamed".*no browser test is called that/);
  });

  it('fails an area that names a test belonging to another area', () => {
    const problems = reviewBasicTests(walks, { Triage: capture, Capture: capture }, AREAS);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Triage names .*written under Capture/);
  });

  it('asks nothing of an area with no browser test, however it is registered', () => {
    assert.deepEqual(reviewBasicTests(walks, { Triage: triage, Capture: capture, 'Ahead of its code': undefined }, AREAS), []);
  });
});

describe('the areas the tests sit under', () => {
  const triage = 'triage.test.ts › Triage › dismissing › leaves the inbox';

  it('fails a browser test under no describe at all, naming it', () => {
    const walks = walksIn({ suites: [{ title: 'loose.test.ts', file: 'loose.test.ts', specs: [{ title: 'floats free', file: 'loose.test.ts', line: 3, column: 1, tests: [] }] }] });
    const problems = reviewBasicTests(walks, {}, ['Triage']);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /loose\.test\.ts › floats free is under no describe at all/);
  });

  it('fails a browser test under an area the registry does not hold', () => {
    const walks = walksIn(listing('triage.test.ts', { 'Item forms': { 'a rule': ['a test'] } }));
    const problems = reviewBasicTests(walks, {}, ['Triage']);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /under "Item forms", which is not an area/);
  });

  it('fails an area that names a basic test while no browser test is left under it', () => {
    const walks = walksIn(listing('triage.test.ts', { Triage: { dismissing: ['leaves the inbox'] } }));
    const problems = reviewBasicTests(walks, { Triage: triage, Focus: 'focus.test.ts › Focus › a rule › a test' }, ['Triage', 'Focus']);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Focus names a basicBrowserTest .* no browser test is under it any more/);
  });
});
