//
// Unit tests for the Test job's record (scripts/lib/test-record.mjs) - the rows
// of "Record what CI's Test job selected, and why, on every run" (issue 539).
// That recording never changes the job's outcome is checked by hand on that
// pull request's CI run.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FAILED_TESTS_CAP } from './failed-tests.mjs';
import { API_ON_CLOUDFLARE, dealPlan, planTests } from './test-shards.mjs';
import { buildRecord, mergeTestRecords, renderSlowTests, renderSummary, slowTests, slowTestsWarning, testLevel } from './test-record.mjs';

const PACKAGES = [
  { name: '@cockpit/shared', dir: 'packages/shared' },
  { name: '@cockpit/api', dir: 'apps/api' },
];

const pr = () => planTests({ event: 'pull_request', packages: PACKAGES });
const recordOf = (plan, reports, changedFiles = []) => buildRecord({ event: 'pull_request', baseCommit: 'abc1234', changedFiles, plan, reports });
const entry = (record, name) => record.packages.find((pkg) => pkg.name === name);

describe('buildRecord', () => {
  it('lists a documentation file as ignored, beside the files that are not', () => {
    const record = recordOf(pr(), {}, ['docs/x.md', 'apps/api/src/a.ts']);
    assert.deepEqual(record.changedFiles, [{ path: 'docs/x.md', ignored: true }, { path: 'apps/api/src/a.ts', ignored: false }]);
  });

  it('carries each package’s mode and reason from the plan', () => {
    const push = planTests({ event: 'push', packages: PACKAGES });
    assert.deepEqual([recordOf(pr(), {}), recordOf(push, {})].map((record) => [entry(record, '@cockpit/shared').mode, entry(record, '@cockpit/shared').reason]), [['full', null], ['full', { rule: 'push to main', path: null }]]);
  });

  it('marks the files that ran and how they ended, and one Vitest knows of but did not run', () => {
    const file = (name) => `apps/api/tests/unit/${name}.test.ts`;
    const reports = { '@cockpit/api': { all: ['a', 'b', 'c'].map(file), ran: [{ file: file('a'), state: 'passed' }, { file: file('b'), state: 'failed' }] } };
    assert.deepEqual(entry(recordOf(pr(), reports), '@cockpit/api').files.map((each) => each.status), ['passed', 'failed', 'not run']);
  });

  it('marks a package with no report, and lists none of its files', () => {
    const api = entry(recordOf(pr(), {}), '@cockpit/api');
    assert.equal(api.report, 'none');
    assert.deepEqual(api.files, []);
  });

  it('names the level of each test file from where it lives', () => {
    assert.equal(testLevel('apps/api/tests/integration/http/a.test.ts'), 'integration');
    assert.equal(testLevel('packages/connectors/teams/tests/contract/a.test.ts'), 'contract');
    assert.equal(testLevel('apps/api/tests/unit/a.test.ts'), 'unit');
    assert.equal(testLevel('tools/x/a.test.ts'), 'other');
  });
});

describe('the failed tests in a record', () => {
  const failedTest = (file, name) => ({ file, name, error: 'expected 1 to be 2' });
  const written = (failedTests, failedTestsMore = 0) => ({ all: [], ran: [], failedTests, failedTestsMore });
  const plan = pr;

  it('names the failed tests of every package, in the order the plan lists them', () => {
    const reports = {
      '@cockpit/api': written([failedTest('apps/api/tests/unit/a.test.ts', 'Triage > a')]),
      '@cockpit/shared': written([failedTest('packages/shared/tests/unit/b.test.ts', 'Menus > b')]),
    };
    assert.deepEqual(recordOf(plan(), reports).failedTests.map((test) => test.name), ['Menus > b', 'Triage > a']);
  });

  it('names no failed test where every test passed, or no package wrote a report', () => {
    assert.deepEqual([recordOf(plan(), { '@cockpit/api': written([]) }), recordOf(plan(), {})].map((record) => [record.failedTests, record.failedTestsMore]), [[[], 0], [[], 0]]);
  });

  it('caps the whole record, not each package, and counts the rest', () => {
    const many = (count) => Array.from({ length: count }, (_, index) => failedTest('a.test.ts', `t${index}`));
    const reports = { '@cockpit/api': written(many(40), 5), '@cockpit/shared': written(many(40)) };
    const record = recordOf(plan(), reports);
    assert.equal(record.failedTests.length, FAILED_TESTS_CAP);
    assert.equal(record.failedTestsMore, 5 + 80 - FAILED_TESTS_CAP);
  });

  it('leaves the files each package marks failed as they were', () => {
    const file = 'apps/api/tests/unit/a.test.ts';
    const reports = { '@cockpit/api': { all: [file], ran: [{ file, state: 'failed' }], failedTests: [failedTest(file, 'a')], failedTestsMore: 0 } };
    assert.deepEqual(entry(recordOf(plan(), reports), '@cockpit/api').files, [{ path: file, level: 'unit', status: 'failed' }]);
  });
});

describe('renderSummary', () => {
  it('renders a record without throwing, marking ignored files and a missing report', () => {
    const changedFiles = ['docs/x.md', 'apps/api/src/x.ts'];
    const text = renderSummary(recordOf(pr(), {}, changedFiles));
    assert.match(text, /`docs\/x\.md` \(ignored\)/);
    assert.match(text, /no report/);
  });
});

describe('slowTests', () => {
  const timed = (duration, timeout = 5000) => ({ '@cockpit/api': { timings: [{ file: 'a.test.ts', name: 'does it', duration, timeout }] } });
  const slowOf = (reports) => slowTests(['@cockpit/api'], reports);

  it('lists a test at 2.6 s of the 5 s default with package, file, name, duration and timeout', () => {
    assert.deepEqual(slowOf(timed(2600)).slow, [{ pkg: '@cockpit/api', file: 'a.test.ts', name: 'does it', duration: 2600, timeout: 5000 }]);
  });

  it('does not list a test at 2.4 s of the 5 s default', () => {
    assert.deepEqual(slowOf(timed(2400)).slow, []);
  });

  it('lists a test with its own 20 s timeout at 11 s, against 20 s', () => {
    assert.equal(slowOf(timed(11000, 20000)).slow[0].timeout, 20000);
  });

  it('does not list a test with its own 20 s timeout at 6 s, never judged against the default', () => {
    assert.deepEqual(slowOf(timed(6000, 20000)).slow, []);
  });

  it('says none took more than half its timeout, with none slow', () => {
    assert.match(renderSlowTests(slowOf(timed(100))), /No test took more than half its timeout/);
    assert.equal(slowTestsWarning(slowOf(timed(100))), null);
  });

  it('lists all twelve slow tests, with one warning giving the count', () => {
    const timings = Array.from({ length: 12 }, (_, i) => ({ file: 'a.test.ts', name: `t${i}`, duration: 4000, timeout: 5000 }));
    const result = slowOf({ '@cockpit/api': { timings } });
    assert.equal(renderSlowTests(result).split('\n').filter((line) => line.startsWith('| @cockpit/api')).length, 12);
    assert.match(slowTestsWarning(result), /^::warning::12 tests /);
  });

  it('keeps a slow test whose name holds a pipe in its own table row', () => {
    const result = slowOf({ '@cockpit/api': { timings: [{ file: 'a.test.ts', name: 'parses a|b', duration: 4000, timeout: 5000 }] } });
    assert.match(renderSlowTests(result), /\| parses a\\\|b \|/);
  });

  it('names a package whose report is missing rather than reporting none slow', () => {
    const result = slowOf({});
    assert.deepEqual(result.unread, ['@cockpit/api']);
    assert.match(renderSlowTests(result), /Could not read the report of @cockpit\/api/);
  });
});

describe('The merged record says what one job\'s record said', () => {
  const API = '@cockpit/api';
  const WEB = '@cockpit/web';
  const ALL = [{ name: API, dir: 'apps/api' }, { name: WEB, dir: 'apps/web' }];
  const apiFile = (n) => `apps/api/tests/unit/${n}.test.ts`;
  const full = planTests({ event: 'push', packages: ALL });

  /** What runner `runner` writes: the API's whole listing, of which it ran `ran` (a name and a state each), or the web package on runner 4. */
  const runnerRecord = (runner, { ran = [], plan = full, reports, extra = {}, changedFiles = [] } = {}) => {
    const dealt = dealPlan(plan, runner);
    const own = reports ?? {
      [API]: { all: ['a', 'b', 'c', 'd', 'e', 'f'].map(apiFile), ran: ran.map(([name, state]) => ({ file: apiFile(name), state })) },
      [WEB]: { all: ['apps/web/tests/unit/w.test.ts'], ran: [{ file: 'apps/web/tests/unit/w.test.ts', state: 'passed' }] },
    };
    return { ...buildRecord({ event: 'push', baseCommit: null, changedFiles, plan: dealt, reports: own, runner }), ...extra };
  };
  const fourRunners = () => [
    runnerRecord(1, { ran: [['a', 'passed'], ['b', 'passed']] }),
    runnerRecord(2, { ran: [['c', 'passed'], ['d', 'passed']] }),
    runnerRecord(3, { ran: [['e', 'passed'], ['f', 'passed']] }),
    runnerRecord(4),
  ];

  it('the API across three records is one package entry holding its files, with its total counted once', () => {
    const merged = mergeTestRecords(fourRunners());
    assert.deepEqual(merged.packages.map((pkg) => pkg.name), [API, WEB]);
    const api = entry(merged, API);
    assert.equal(api.report, 'written');
    assert.equal(api.files.length, 6);
    assert.deepEqual(api.files.map((file) => file.status), Array(6).fill('passed'));
    assert.equal(entry(merged, WEB).files.length, 1);
    assert.deepEqual(merged.runners, [1, 2, 3, 4].map((index) => ({ index, report: 'written' })));
  });

  it('a test that failed on one runner is named failed in the merged record, with its name', () => {
    const records = fourRunners();
    records[1] = runnerRecord(2, { ran: [['c', 'passed'], ['d', 'failed']], extra: { failedTests: [{ file: apiFile('d'), name: 'Triage > x', error: 'boom' }], failedTestsMore: 0 } });
    const merged = mergeTestRecords(records);
    assert.equal(entry(merged, API).files.find((file) => file.path === apiFile('d')).status, 'failed');
    assert.deepEqual(merged.failedTests, [{ file: apiFile('d'), name: 'Triage > x', error: 'boom' }]);
  });

  it('a runner that left no record is named missing and its package reads as no report, never as having run nothing', () => {
    const merged = mergeTestRecords(fourRunners().filter((record) => record.runner !== 2));
    assert.deepEqual(merged.runners.map((runner) => runner.report), ['written', 'missing', 'written', 'written']);
    const api = entry(merged, API);
    assert.equal(api.report, 'none');
    assert.deepEqual(api.files, []);
    assert.equal(entry(merged, WEB).report, 'written');
    assert.match(renderSummary(merged), /Runner 2 left no record/);
  });

  it('the last runner missing leaves the packages it owns out and says so, and no runner at all merges to nothing', () => {
    const merged = mergeTestRecords(fourRunners().slice(0, 3));
    assert.deepEqual(merged.packages.map((pkg) => pkg.name), [API]);
    assert.equal(merged.runners[3].report, 'missing');
    assert.equal(mergeTestRecords([]), null);
  });

  it('a runner whose package wrote no report is named none', () => {
    const records = fourRunners();
    records[2] = runnerRecord(3, { reports: {} });
    const merged = mergeTestRecords(records);
    assert.equal(merged.runners[2].report, 'none');
    assert.equal(entry(merged, API).report, 'none');
    assert.match(renderSummary(merged), /Runner 3 left no report/);
  });

  it('the event, base commit and changed files are taken once, and a runner that disagrees is named', () => {
    const records = fourRunners();
    assert.equal(mergeTestRecords(records).disagreements, undefined);
    records[1] = { ...records[1], baseCommit: 'def5678' };
    records[3] = { ...records[3], changedFiles: [{ path: 'x.ts', ignored: false }] };
    const merged = mergeTestRecords(records);
    assert.deepEqual(merged.disagreements, ['baseCommit', 'changedFiles']);
    assert.equal(merged.baseCommit, null);
    assert.match(renderSummary(merged), /disagree on baseCommit, changedFiles/);
  });

  it('a package whose mode differs between its parts is named', () => {
    const records = fourRunners();
    records[1] = runnerRecord(2, { plan: { ...full, packages: full.packages.map((pkg) => ({ ...pkg, mode: 'changed' })) }, ran: [['c', 'passed']] });
    assert.deepEqual(mergeTestRecords(records).disagreements, [`${API} mode`]);
  });

  it('the slow-test listing is drawn over every runner\'s tests', () => {
    const timing = (file, name) => ({ file, name, duration: 4000, timeout: 5000 });
    const reports = (file) => ({
      [API]: { all: [apiFile('a')], ran: [{ file: apiFile('a'), state: 'passed' }], timings: [timing(file, 'slow one')] },
      [WEB]: { all: ['w'], ran: [{ file: 'w', state: 'passed' }], timings: [timing('apps/web/tests/unit/w.test.ts', 'slow web')] },
    });
    const merged = mergeTestRecords([runnerRecord(1, { reports: reports(apiFile('a')) }), runnerRecord(2, { reports: reports(apiFile('c')) }), runnerRecord(4, { reports: reports('x') })]);
    assert.deepEqual(merged.slowTests.slow.map(({ pkg, name }) => `${pkg} ${name}`), [`${API} slow one`, `${API} slow one`, `${WEB} slow web`]);
    assert.match(renderSlowTests(merged.slowTests), /3 took more than half their timeout/);
  });

  describe('a pull request, whose API tests run on Node and, some of them, on the simulation too', () => {
    const beforeMerge = planTests({ event: 'pull_request', packages: ALL });
    const onNode = (ran) => ({ all: ['a', 'b'].map(apiFile), ran: ran.map(([name, state]) => ({ file: apiFile(name), state })) });
    const onCloudflare = (state) => ({ all: [apiFile('a')], ran: [{ file: apiFile('a'), state }] });
    const web = { all: ['apps/web/tests/unit/w.test.ts'], ran: [] };
    /** Every runner's record, where each ran everything it was dealt as `reports` says. */
    const merged = (reports) => mergeTestRecords([1, 2, 3, 4].map((runner) => ({ ...runnerRecord(runner, { plan: beforeMerge, reports }), event: 'pull_request' })));

    it('is one entry for the API, with a file that ran on both counted once', () => {
      const record = merged({ [API]: onNode([['a', 'passed'], ['b', 'passed']]), [API_ON_CLOUDFLARE]: onCloudflare('passed'), [WEB]: web });
      assert.deepEqual(record.packages.map((pkg) => pkg.name).sort(), [API, WEB]);
      assert.deepEqual(entry(record, API).files.map((file) => [file.path, file.status]), [[apiFile('a'), 'passed'], [apiFile('b'), 'passed']]);
    });

    it('says a test failed where it failed on the simulation alone', () => {
      const record = merged({ [API]: onNode([['a', 'passed'], ['b', 'passed']]), [API_ON_CLOUDFLARE]: onCloudflare('failed'), [WEB]: web });
      assert.equal(entry(record, API).files[0].status, 'failed');
    });

    it('says the API left no report where its run on the simulation wrote none', () => {
      const record = merged({ [API]: onNode([['a', 'passed'], ['b', 'passed']]), [WEB]: web });
      assert.equal(entry(record, API).report, 'none');
    });
  });
});
