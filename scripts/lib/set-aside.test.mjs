import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  LIST_PATH,
  checkList,
  countPlaywrightRun,
  countVitestRuns,
  deleteDate,
  findEntry,
  nameExistsIn,
  nightlyMarker,
  nightlyPlan,
  nightsIn,
  parseList,
  pastTwoWeeks,
  renderNightly,
  renderRound,
  renderTicket,
  usableList,
  vitestPlaces,
  withNight,
} from './set-aside.mjs';

const line = (over = {}) => JSON.stringify({ file: 'apps/web/tests/unit/a.test.tsx', name: 'Triage > a dismissed item > leaves the lists', issue: 2354, since: '2026-12-15', ...over });

const source = [
  "describe('Triage', () => {",
  "  describe('a dismissed item', () => {",
  "    it('leaves the lists', () => {});",
  '  });',
  '});',
].join('\n');

const files = {
  'apps/web/tests/unit/a.test.tsx': source,
  'apps/web/vitest.config.ts': '',
  'apps/api/tests/contract/claude.test.ts': source,
  'apps/api/vitest.config.ts': '',
  'scripts/lib/other.test.mjs': source,
  'tests/e2e/capture.test.ts': "test.describe('Capture', () => { test('a thought is kept', () => {}); });",
};
const read = (path) => files[path] ?? null;

const repoFile = (path) => new URL(`../../${path}`, import.meta.url);

describe('The list stays true', () => {
  it('holds for the repository’s own list, so a renamed test cannot stay hidden', () => {
    const inRepo = (path) => (existsSync(repoFile(path)) ? readFileSync(repoFile(path), 'utf8') : null);
    assert.deepEqual(checkList(readFileSync(repoFile(LIST_PATH), 'utf8'), inRepo), []);
  });

  describe('each line of the list is judged', () => {
    for (const { situation, text, problem } of [
      { situation: 'names a test that exists, with a ticket and a date', text: line(), problem: null },
      { situation: 'names a test that does not exist', text: line({ name: 'Triage > a dismissed item > is erased' }), problem: /line 1 names "Triage > a dismissed item > is erased", which is no test in apps\/web\/tests\/unit\/a\.test\.tsx/ },
      { situation: 'names a file that does not exist', text: line({ file: 'apps/web/tests/unit/gone.test.tsx' }), problem: /line 1 names apps\/web\/tests\/unit\/gone\.test\.tsx, which does not exist/ },
      { situation: 'has no ticket', text: JSON.stringify({ file: 'apps/web/tests/unit/a.test.tsx', name: 'x', since: '2026-12-15' }), problem: /line 1 has no ticket/ },
      { situation: 'has a ticket that is not a number', text: line({ issue: '2354' }), problem: /line 1 has no ticket/ },
      { situation: 'has no date', text: line({ since: undefined }), problem: /line 1 has no valid `since` date/ },
      { situation: 'has a date that is not a day', text: line({ since: '2026-02-30' }), problem: /line 1 has no valid `since` date/ },
      { situation: 'is not JSON', text: '{"file": ', problem: /line 1 is not JSON/ },
      { situation: 'names its file with backslashes', text: line({ file: 'apps\\web\\tests\\unit\\a.test.tsx' }), problem: /line 1 names its file with backslashes/ },
      { situation: 'is older than two weeks', text: line({ since: '2026-11-01' }), problem: null },
      { situation: 'names a contract test', text: line({ file: 'apps/api/tests/contract/claude.test.ts' }), problem: /contract test/ },
      { situation: 'names a test that only node --test runs', text: line({ file: 'scripts/lib/other.test.mjs' }), problem: /only Vitest tests and browser tests can be set aside/ },
      { situation: 'names a browser test', text: line({ file: 'tests/e2e/capture.test.ts', name: 'Capture > a thought is kept' }), problem: null },
    ]) {
      it(`${situation} ${problem ? 'fails, naming the line' : 'passes'}`, () => {
        const found = checkList(text, read);
        if (problem) assert.match(found.join('\n'), problem);
        else assert.deepEqual(found, []);
      });
    }
  });

  it('names the second line where a test is listed twice', () => {
    assert.match(checkList(`${line()}\n\n${line({ issue: 1 })}`, read).join('\n'), /line 3 sets aside .* again, which line 1 already does/);
  });

  it('passes an empty list', () => {
    assert.deepEqual(checkList('', read), []);
    assert.deepEqual(checkList('\n', read), []);
  });

  it('is empty to the runners where a line cannot be read, so nothing is skipped', () => {
    assert.equal(usableList(`${line()}\nnot json`).entries.length, 0);
    assert.equal(usableList(`${line()}\n`).entries.length, 1);
    assert.equal(parseList(undefined).entries.length, 0);
  });
});

describe('A name is a test of the file', () => {
  for (const { situation, name, text, exists } of [
    { situation: 'a test inside two describes', name: 'Triage > a dismissed item > leaves the lists', text: source, exists: true },
    { situation: 'a name with a title missing', name: 'Triage > leaves the lists', text: source, exists: true },
    { situation: 'a name that is nowhere', name: 'Triage > a dismissed item > is erased', text: source, exists: false },
    { situation: 'a title with an escaped quote', name: "Capture > can't fail", text: "describe('Capture', () => { it('can\\'t fail', () => {}); });", exists: true },
    { situation: 'a title in double quotes', name: 'Capture > says "hello"', text: "describe('Capture', () => { it(\"says \\\"hello\\\"\", () => {}); });", exists: true },
    { situation: 'a title in a template', name: 'Capture > keeps it', text: 'describe(`Capture`, () => { it(`keeps it`, () => {}); });', exists: true },
    { situation: 'a title with a typographic quote, left as it is', name: 'Capture > it’s kept', text: "describe('Capture', () => { it('it’s kept', () => {}); });", exists: true },
    { situation: 'a typographic quote against a straight one', name: "Capture > it's kept", text: "describe('Capture', () => { it('it’s kept', () => {}); });", exists: false },
    { situation: 'a title holding the joiner itself', name: 'Updating > a > b is kept', text: "describe('Updating', () => { it('a > b is kept', () => {}); });", exists: true },
    { situation: 'a modifier on the test', name: 'Capture > is kept', text: "describe('Capture', () => { it.skip('is kept', () => {}); it.only('x', () => {}); });", exists: true },
    { situation: 'a test.describe of Playwright', name: 'Capture > is kept', text: "test.describe('Capture', () => { test('is kept', async () => {}); });", exists: true },
    { situation: 'a conditional skip', name: 'Capture > is kept', text: "describe('Capture', () => { it.skipIf(process.env.CI)('is kept', () => {}); });", exists: true },
    { situation: 'a table with a $name', name: 'An action > shows a pin in the inbox', text: "describe('An action', () => { it.each(rows)('shows $what in the $where', () => {}); });", exists: true },
    { situation: 'a table title with a %s', name: 'An action > shows 3 rows', text: "describe('An action', () => { it.each(rows)('shows %s rows', () => {}); });", exists: true },
    { situation: 'a table title that does not fit', name: 'An action > hides a pin', text: "describe('An action', () => { it.each(rows)('shows $what', () => {}); });", exists: false },
    { situation: 'a template table', name: 'An action > adds 2', text: 'describe(\'An action\', () => { it.each`\n a | b\n ${1} | ${2}\n`(\'adds $b\', () => {}); });', exists: true },
    { situation: 'a describe.each', name: 'A pin > is kept', text: "describe.each(rows)('A $name', () => { it('is kept', () => {}); });", exists: true },
    { situation: 'a title with a ${} in a template', name: 'Capture > keeps 7 things', text: 'describe("Capture", () => { it(`keeps ${n} things`, () => {}); });', exists: true },
    { situation: 'a title that is only placeholders, whose text is written elsewhere in the file', name: 'Capture > phone', text: "describe('Capture', () => { it.each(['phone', 'desk'])('$device', () => {}); });", exists: true },
    { situation: 'a title that is only placeholders, whose text is nowhere else', name: 'Capture > tablet', text: "describe('Capture', () => { it.each(['phone', 'desk'])('$device', () => {}); });", exists: false },
    { situation: 'a table row as Vitest prints it, in quotes', name: "Capture > 'a Merge of two'", text: "describe('Capture', () => { it.each([{ situation: 'a Merge of two' }])('$situation', () => {}); });", exists: true },
    { situation: 'a table row as Vitest prints it, cut short', name: "Capture > 'a connector that names some of…'", text: "describe('Capture', () => { it.each([{ situation: 'a connector that names some of its mailboxes' }])('$situation', () => {}); });", exists: true },
    { situation: 'a table row cut short that no row starts with', name: "Capture > 'a connector that names none of…'", text: "describe('Capture', () => { it.each([{ situation: 'a connector that names some of its mailboxes' }])('$situation', () => {}); });", exists: false },
    { situation: 'a table with type arguments', name: "Capture > 'a Merge of two'", text: "describe('Capture', () => { it.each<{ situation: string; make: () => Promise<void> }>([{ situation: 'a Merge of two' }])('$situation', () => {}); });", exists: true },
    { situation: 'a call that is not a test', name: 'Capture > is kept', text: "describe('Capture', () => { /is kept/.test('is kept'); expect(x).test('is kept'); });", exists: false },
    { situation: 'a title only in a comment', name: 'Capture > is kept', text: "describe('Capture', () => { // it('is kept', () => {})\n });", exists: false },
    { situation: 'a regular expression with a quote before the title', name: 'Capture > is kept', text: "const quote = /'/;\ndescribe('Capture', () => { it('is kept', () => {}); });", exists: true },
  ]) {
    it(`${situation} ${exists ? 'is found' : 'is not found'}`, () => {
      assert.equal(nameExistsIn(name, text), exists);
    });
  }
});

describe('A test on the list is told from one that is not', () => {
  const entries = parseList(line()).entries;
  for (const { situation, file, name, found } of [
    { situation: 'the repo-relative path', file: 'apps/web/tests/unit/a.test.tsx', name: entries[0].name, found: true },
    { situation: 'an absolute path with Windows separators', file: 'C:\\GitHub\\Cockpit\\apps\\web\\tests\\unit\\a.test.tsx', name: entries[0].name, found: true },
    { situation: 'an absolute path on Linux', file: '/home/runner/work/cockpit/apps/web/tests/unit/a.test.tsx', name: entries[0].name, found: true },
    { situation: 'the same name in another file', file: 'apps/web/tests/unit/b.test.tsx', name: entries[0].name, found: false },
    { situation: 'a file that only ends the same way', file: 'apps/web/tests/unit/xa.test.tsx', name: entries[0].name, found: false },
    { situation: 'another test of the same file', file: 'apps/web/tests/unit/a.test.tsx', name: 'Triage > another', found: false },
  ]) {
    it(`${situation} ${found ? 'is on the list' : 'is not'}`, () => {
      assert.equal(findEntry(entries, file, name) !== undefined, found);
    });
  }
});

describe('Two weeks without a fix', () => {
  const entries = parseList([line({ since: '2026-12-01' }), line({ name: 'b', since: '2026-12-02' }), line({ name: 'c', since: '2026-12-15' })].join('\n')).entries;

  it('is deleted on the day two weeks after it was set aside', () => {
    assert.equal(deleteDate('2026-12-15'), '2026-12-29');
    assert.equal(deleteDate('2026-12-25'), '2027-01-08');
  });

  it('finds the lines past it, and none before', () => {
    assert.deepEqual(pastTwoWeeks(entries, '2026-12-15').map((entry) => entry.name), [entries[0].name]);
    assert.deepEqual(pastTwoWeeks(entries, '2026-12-16').map((entry) => entry.name), [entries[0].name, 'b']);
    assert.deepEqual(pastTwoWeeks(entries, '2026-12-14'), []);
  });

  it('is stated on the ticket the nightly run writes to, with what to do', () => {
    const past = renderNightly({ entry: entries[0], nights: [], today: '2026-12-16' });
    assert.match(past, /is past two weeks/);
    assert.match(past, /A session should delete the test and its line/);
    const before = renderNightly({ entry: entries[2], nights: [], today: '2026-12-16' });
    assert.match(before, /deleted on 2026-12-29 if it is not fixed/);
    assert.doesNotMatch(before, /past two weeks/);
  });
});

describe('What a round and a ticket say', () => {
  const entries = parseList(line({ issue: 7 })).entries;

  it('gives the list’s length and each test it left out, one to a line', () => {
    assert.equal(renderRound({ listed: 0, skipped: [] }), 'Set aside: nothing is on the list.');
    assert.equal(renderRound({ listed: 3, skipped: entries }), ['Set aside: 3 on the list, 1 left out of this run.', '  apps/web/tests/unit/a.test.tsx: Triage > a dismissed item > leaves the lists (issue 7, since 2026-12-15)'].join('\n'));
  });

  it('says what is no longer checked, how it was seen, the day and the day it is deleted', () => {
    const { title, body } = renderTicket({ file: 'apps/web/tests/unit/a.test.tsx', name: 'Triage > x', seen: 'failed and passed on abc123', unchecked: 'that a dismissed item leaves the lists', today: '2026-12-15' });
    assert.equal(title, 'Set aside: Triage > x');
    assert.match(body, /No longer checked:\*\* that a dismissed item leaves the lists/);
    assert.match(body, /How it was seen:\*\* failed and passed on abc123/);
    assert.match(body, /Set aside on:\*\* 2026-12-15/);
    assert.match(body, /Deleted on:\*\* 2026-12-29/);
    assert.match(body, /remove its line from `tests\/set-aside\.jsonl`/);
  });

  it('shows a name holding a tag or a backtick whole, on the ticket and in the nightly comment', () => {
    const name = 'Panels > Out of <parent> makes `x` a row';
    const shown = '`` Panels > Out of <parent> makes `x` a row ``';
    assert.ok(renderTicket({ file: 'f', name, seen: 's', today: '2026-12-15' }).body.includes(`The test ${shown} in`));
    assert.ok(renderNightly({ entry: { file: 'f', name, issue: 1, since: '2026-12-15' }, nights: [], today: '2026-12-15' }).includes(shown));
  });

  it('says the test’s own name is no longer checked where nothing else was said', () => {
    assert.match(renderTicket({ file: 'f', name: 'Triage > x', seen: 's', today: '2026-12-15' }).body, /No longer checked:\*\* what `Triage > x` checks/);
  });
});

describe('The nightly count', () => {
  const entry = parseList(line()).entries[0];

  it('runs the listed Vitest tests by the package that runs them, and the browser tests together', () => {
    const listed = parseList(
      [
        line(),
        line({ name: 'b' }),
        line({ file: 'apps/api/tests/unit/x.test.ts', name: 'c' }),
        line({ file: 'tests/e2e/capture.test.ts', name: 'Capture > a thought is kept' }),
      ].join('\n'),
    ).entries;
    const { packages, browserTests } = nightlyPlan(listed, (path) => path in files);
    assert.deepEqual([...packages].map(([folder, tests]) => [folder, tests.length]), [['apps/web', 2], ['apps/api', 1]]);
    assert.deepEqual(browserTests.map((test) => test.file), ['tests/e2e/capture.test.ts']);
  });

  it('counts the API’s tests on Node and on Cloudflare’s simulation apart, and every other package’s once', () => {
    const exists = (path) => path === 'apps/api/vitest.simulation.config.ts';
    assert.deepEqual(vitestPlaces('apps/api', exists).map((place) => [place.where, place.args.join(' ')]), [['Node', ''], ['Cloudflare simulation', '--config vitest.simulation.config.ts']]);
    assert.deepEqual(vitestPlaces('apps/web', exists), [{ where: '', args: [] }]);
  });

  it('keeps one line to a night, the last fourteen, and finds its comment again by a hidden marker', () => {
    let nights = [];
    for (let day = 1; day <= 20; day += 1) nights = withNight(nights, { date: `2026-12-${String(day).padStart(2, '0')}`, counts: [{ where: '', failed: day, passed: 20 - day, notRun: 0, of: 20 }] });
    nights = withNight(nights, { date: '2026-12-20', counts: [{ where: '', failed: 0, passed: 20, notRun: 0, of: 20 }] });
    assert.equal(nights.length, 14);
    assert.equal(nights[0].date, '2026-12-07');
    assert.equal(nights.at(-1).counts[0].failed, 0);
    const comment = renderNightly({ entry, nights, today: '2026-12-21' });
    assert.ok(comment.startsWith(nightlyMarker(entry)));
    assert.deepEqual(nightsIn(comment), nights);
    assert.equal((comment.match(/^- 2026/gm) ?? []).length, 14);
  });

  it('reads no nights from a comment it did not write', () => {
    assert.deepEqual(nightsIn('hello'), []);
    assert.deepEqual(nightsIn('<!-- cockpit-set-aside-nights !!! -->'), []);
  });

  it('writes a test that never ran as not run, never as no failures', () => {
    const comment = renderNightly({ entry, nights: [{ date: '2026-12-16', counts: [{ where: 'desktop', failed: 0, passed: 0, notRun: 20, of: 20 }, { where: 'phone', failed: 2, passed: 17, notRun: 1, of: 20 }] }], today: '2026-12-16' });
    assert.match(comment, /desktop: not run \(20 of 20\); phone: failed 2, passed 17, not run 1 of 20/);
  });

  it('counts a Vitest test per run: failed, passed, or not run where a run wrote nothing or never reached it', () => {
    const report = (status) => ({ testResults: [{ name: 'C:\\repo\\apps\\web\\tests\\unit\\a.test.tsx', assertionResults: [{ ancestorTitles: ['Triage', 'a dismissed item'], title: 'leaves the lists', status }] }] });
    const counted = countVitestRuns([entry], [report('passed'), report('failed'), report('skipped'), null, { testResults: [] }]);
    assert.deepEqual(counted, [{ failed: 1, passed: 1, notRun: 3, of: 5 }]);
  });

  it('counts a test per device, and a device that never ran it as not run', () => {
    const listed = parseList(JSON.stringify({ file: 'tests/e2e/capture.test.ts', name: 'Capture > a thought is kept', issue: 5, since: '2026-12-15' })).entries[0];
    const result = (projectName, status) => ({ projectName, status, results: [] });
    const report = { suites: [{ title: 'capture.test.ts', file: 'capture.test.ts', suites: [{ title: 'Capture', specs: [{ title: 'a thought is kept', tests: [result('desktop', 'expected'), result('desktop', 'unexpected'), result('desktop', 'skipped'), result('phone', 'unexpected')] }] }] }] };
    assert.deepEqual(countPlaywrightRun([listed], report, ['desktop', 'phone'], 3), [
      [
        { where: 'desktop', failed: 1, passed: 1, notRun: 1, of: 3 },
        { where: 'phone', failed: 1, passed: 0, notRun: 2, of: 3 },
      ],
    ]);
    assert.deepEqual(countPlaywrightRun([listed], null, ['desktop'], 3), [[{ where: 'desktop', failed: 0, passed: 0, notRun: 3, of: 3 }]]);
  });
});
