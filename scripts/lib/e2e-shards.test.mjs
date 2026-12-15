//
// Dealing the browser tests across the E2E (F3) shards. The listings here are
// shaped as `playwright test --list --reporter=json` writes them: a suite per
// file, `describe` blocks as nested suites, and each spec's tests one per
// project.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { dealShard, listTests, projectWalksIn } from './e2e-shards.mjs';

/** A spec titled `title` that runs under both projects. */
const spec = (title) => ({ title, tests: [{ projectName: 'desktop' }, { projectName: 'phone' }] });

/** A listing of `files`, each `{ file, area, titles }`, with the setup file Playwright lists beside them. */
const listing = (files) => ({
  suites: [
    { file: 'support/sign-in.setup.ts', specs: [{ title: 'sign in Ada', tests: [{ projectName: 'desktop sign-in' }] }] },
    ...files.map(({ file, area, titles }) => ({ file, specs: [], suites: [{ title: area, specs: titles.map(spec) }] })),
  ],
});

const TIER = listing([
  { file: 'capture.test.ts', area: 'Capture', titles: ['captures', 'captures offline', 'captures a link'] },
  { file: 'triage.test.ts', area: 'Triage', titles: ['snoozes', 'files'] },
]);

const all = (total) => Array.from({ length: total }, (_, at) => dealShard(TIER, { index: at + 1, total }).lines);

describe('dealing the tests across the shards', () => {
  it('lists each test once per project, leaving out the setup file', () => {
    const walks = projectWalksIn(TIER);
    assert.equal(walks.length, 10);
    assert.deepEqual(walks[0], { project: 'desktop', file: 'capture.test.ts', titles: ['Capture', 'captures'] });
    assert.ok(walks.every(({ file }) => file.endsWith('.test.ts')));
  });

  it('names each test as a test-list line: its project, its file and every title down to its own', () => {
    assert.equal(dealShard(TIER, { index: 1, total: 4 }).lines[0], '[desktop] › capture.test.ts › Capture › captures');
  });

  it('deals every test to exactly one shard', () => {
    const dealt = all(4).flat();
    assert.equal(dealt.length, 10);
    assert.equal(new Set(dealt).size, 10);
  });

  it('deals them round-robin, so no shard holds more than one test over another', () => {
    assert.deepEqual(all(4).map((lines) => lines.length), [3, 3, 2, 2]);
  });

  it('gives every shard both projects, where contiguous blocks would give each one project', () => {
    const projects = all(2).map((lines) => new Set(lines.map((line) => line.split(' › ')[0])));
    assert.deepEqual(projects.map((held) => [...held].sort()), [['[desktop]', '[phone]'], ['[desktop]', '[phone]']]);
  });

  it('deals a shard no test where there are fewer tests than shards, an empty list rather than an error', () => {
    const one = listing([{ file: 'capture.test.ts', area: 'Capture', titles: ['captures'] }]);
    assert.deepEqual(dealShard(one, { index: 4, total: 4 }), { lines: [], reason: null });
  });

  it('adds no title for an untitled describe, which Playwright leaves out of a test\'s path', () => {
    const untitled = { suites: [{ file: 'triage.test.ts', specs: [], suites: [{ title: 'Triage', specs: [], suites: [{ title: '', specs: [spec('files')] }] }] }] };
    assert.equal(dealShard(untitled, { index: 1, total: 2 }).lines[0], '[desktop] › triage.test.ts › Triage › files');
  });

  describe('a selection', () => {
    const inArea = (area) => (walk) => walk.titles[0] === area;

    it('is the tests the selection keeps, as test-list lines, with no shard', () => {
      assert.deepEqual(listTests(TIER, inArea('Triage')).lines, ['[desktop] › triage.test.ts › Triage › snoozes', '[desktop] › triage.test.ts › Triage › files', '[phone] › triage.test.ts › Triage › snoozes', '[phone] › triage.test.ts › Triage › files']);
    });

    it('keeps one project of a test where the selection says so', () => {
      const lines = listTests(TIER, (walk) => walk.project === 'desktop' && walk.titles.at(-1) === 'files').lines;
      assert.deepEqual(lines, ['[desktop] › triage.test.ts › Triage › files']);
    });

    it('is dealt round-robin over the tests it keeps, not over every test, so every shard has its share of it', () => {
      const dealt = Array.from({ length: 4 }, (_, at) => dealShard(TIER, { index: at + 1, total: 4 }, inArea('Capture')).lines);
      assert.deepEqual(dealt.map((lines) => lines.length), [2, 2, 1, 1]);
      assert.equal(new Set(dealt.flat()).size, 6);
      assert.ok(dealt.flat().every((line) => line.includes('Capture')));
    });

    it('is dealt no test by a shard past its tests, an empty list', () => {
      assert.deepEqual(dealShard(TIER, { index: 4, total: 4 }, (walk) => walk.titles.at(-1) === 'files' && walk.project === 'desktop'), { lines: [], reason: null });
    });

    it('is refused where any test of the whole listing cannot be named, even one the selection leaves out', () => {
      const mixed = listing([{ file: 'capture.test.ts', area: 'Capture', titles: ['captures'] }, { file: 'triage.test.ts', area: 'Triage', titles: ['files '] }]);
      assert.equal(listTests(mixed, inArea('Capture')).lines, null);
      assert.equal(dealShard(mixed, { index: 1, total: 4 }, inArea('Capture')).lines, null);
    });
  });

  describe('refuses a deal, naming the test, where some test would not run exactly once', () => {
    const refused = (titles) => dealShard(listing([{ file: 'triage.test.ts', area: 'Triage', titles }]), { index: 1, total: 4 });

    it('a title holding the list\'s delimiter, which no line could match', () => {
      const { lines, reason } = refused(['opens Settings › Follow-ups']);
      assert.equal(lines, null);
      assert.match(reason, /opens Settings › Follow-ups/);
      assert.match(reason, /triage\.test\.ts/);
    });

    it('a title edged with spaces, which Playwright trims from the line', () => {
      assert.equal(refused(['files ']).lines, null);
    });

    it('a title that begins another test\'s path, whose line would run that test too', () => {
      const nested = { suites: [{ file: 'triage.test.ts', specs: [], suites: [{ title: 'Triage', specs: [spec('files')], suites: [{ title: 'files', specs: [spec('to a Panel')] }] }] }] };
      assert.equal(dealShard(nested, { index: 1, total: 4 }).lines, null);
    });
  });
});
