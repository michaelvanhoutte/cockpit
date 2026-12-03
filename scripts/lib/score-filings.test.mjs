//
// Unit tests for what `pnpm filings:score` decides, run by `node --test` from
// the Scripts step, like the rest of scripts/lib. What the route reads from the
// account, and that it writes nothing, is
// apps/api/tests/integration/http/filing-score.test.ts's.
//

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  buildReport,
  guessLanguage,
  judge,
  MOST_NOTES,
  NOTES_PER_REQUEST,
  nextReportName,
  readArguments,
  scoreRun,
  scoringPath,
} from './score-filings.mjs';

/** A suggestion as the route answers one. */
const suggestion = (kind, targetId, sureness = 'likely') => ({ kind, targetId, targetName: `${kind} ${targetId}`, reason: 'it fits', sureness });

/** A note the route replayed, sitting where it says. */
function replayed({
  id = 'note',
  workspace = 'Work',
  note = 'ring the plumber about the boiler tomorrow morning',
  suggestions = [],
  panels = [],
  inside = [],
  mergedInto = null,
  how = null,
} = {}) {
  return {
    itemId: id,
    status: 'scored',
    workspaceId: `ws-${workspace}`,
    workspace,
    note,
    decidedAt: '2026-09-09T10:00:00.000Z',
    how,
    suggestions,
    sitsNow: {
      panels: panels.map((one) => ({ id: one, name: `Panel ${one}` })),
      inside: inside.map((one) => ({ id: one, title: `Item ${one}` })),
      mergedInto: mergedInto === null ? null : { id: mergedInto, title: `Item ${mergedInto}` },
    },
  };
}

describe('a replayed note is scored against where it sits now', () => {
  for (const { situation, note, hit1, hit3 } of [
    { situation: 'the top suggestion names the Panel holding it', note: replayed({ suggestions: [suggestion('panel', 'a')], panels: ['a'] }), hit1: true, hit3: true },
    {
      situation: 'the top suggestion names one of two Panels holding it',
      note: replayed({ suggestions: [suggestion('panel', 'b')], panels: ['a', 'b'] }),
      hit1: true,
      hit3: true,
    },
    {
      situation: 'the matching suggestion is the second',
      note: replayed({ suggestions: [suggestion('panel', 'x'), suggestion('panel', 'a')], panels: ['a'] }),
      hit1: false,
      hit3: true,
    },
    {
      situation: 'the matching suggestion is the fourth',
      note: replayed({ suggestions: ['x', 'y', 'z', 'a'].map((one) => suggestion('panel', one)), panels: ['a'] }),
      hit1: false,
      hit3: false,
    },
    {
      situation: 'a child of the Item it is now inside',
      note: replayed({ suggestions: [suggestion('parent', 'i')], inside: ['i'] }),
      hit1: true,
      hit3: true,
    },
    {
      situation: 'a merge into the Item it was merged into',
      note: replayed({ suggestions: [suggestion('merge', 'i')], mergedInto: 'i' }),
      hit1: true,
      hit3: true,
    },
    {
      situation: 'a child of the Item it was merged into',
      note: replayed({ suggestions: [suggestion('parent', 'i')], mergedInto: 'i' }),
      hit1: false,
      hit3: false,
    },
  ]) {
    it(`${situation}: top-1 ${hit1 ? 'hit' : 'miss'}, top-3 ${hit3 ? 'hit' : 'miss'}`, () => {
      const judgement = judge(note);
      assert.equal(judgement.hit1, hit1);
      assert.equal(judgement.hit3, hit3);
    });
  }

  it('a note that sits nowhere now, or whose call did not answer, is not scored and never a miss', () => {
    assert.equal(judge(replayed({ suggestions: [suggestion('panel', 'a')] })).scored, false);
    assert.equal(judge({ itemId: 'n', status: 'not-scored', why: 'the call failed' }).scored, false);
  });
});

describe('misses are grouped by kind, and hit rates split by sureness, Workspace and language', () => {
  const reportOf = (results, run = {}) =>
    buildReport({
      user: 'tenant-anna',
      commit: 'abc12345',
      when: '2026-12-02T10:00:00.000Z',
      run: { asked: results.length, found: results.length, results, left: 0, stoppedBecause: null, ...run },
    });

  for (const { situation, note, heading } of [
    {
      situation: 'an Item suggested, a Panel chosen',
      note: replayed({ suggestions: [suggestion('parent', 'i')], panels: ['a'] }),
      heading: 'an Item suggested where a Panel was chosen (1)',
    },
    {
      situation: 'a Panel suggested, an Item chosen',
      note: replayed({ suggestions: [suggestion('panel', 'a')], inside: ['i'] }),
      heading: 'a Panel suggested where an Item was chosen (1)',
    },
    { situation: 'the wrong Panel', note: replayed({ suggestions: [suggestion('panel', 'x')], panels: ['a'] }), heading: 'the wrong Panel (1)' },
    { situation: 'no suggestion', note: replayed({ panels: ['a'] }), heading: 'nothing suggested (1)' },
  ]) {
    it(`${situation} is listed under "${heading}"`, () => {
      const report = reportOf([note]);
      assert.ok(report.includes(heading), report);
    });
  }

  it('counts a note with no suggestion in the totals and out of the hit rate', () => {
    const report = reportOf([
      replayed({ id: 'a', suggestions: [suggestion('panel', 'a')], panels: ['a'] }),
      replayed({ id: 'b', panels: ['a'] }),
    ]);
    assert.match(report, /Scored 2, not scored 0/);
    assert.match(report, /No suggestion for 1 of the 2 scored/);
    assert.match(report, /All: top-1 1\/1 \(100%\), top-3 1\/1 \(100%\)/);
  });

  it('gives one hit rate each to notes of sureness sure, likely and maybe', () => {
    const report = reportOf(
      ['sure', 'likely', 'maybe'].map((sureness, at) => replayed({ id: `n${at}`, suggestions: [suggestion('panel', 'a', sureness)], panels: ['a'] })),
    );
    for (const sureness of ['sure', 'likely', 'maybe']) assert.match(report, new RegExp(`  ${sureness}: top-1 1/1`));
  });

  it('gives each Workspace a line, and the total', () => {
    const report = reportOf([
      replayed({ id: 'a', workspace: 'Work', suggestions: [suggestion('panel', 'a')], panels: ['a'] }),
      replayed({ id: 'b', workspace: 'Home', suggestions: [suggestion('panel', 'x')], panels: ['a'] }),
    ]);
    assert.match(report, /  Home: top-1 0\/1/);
    assert.match(report, /  Work: top-1 1\/1/);
    assert.match(report, /  all: top-1 1\/2/);
  });

  it('says beside its numbers that a few points between two runs is noise', () => {
    assert.match(reportOf([replayed({ suggestions: [suggestion('panel', 'a')], panels: ['a'] })]), /few points between two runs of 100 is noise/);
  });

  it('says how often the suggestion was taken, out of the filings where it is known, with unknown on its own line', () => {
    const hows = ['suggestion', 'suggestion', 'suggestion', 'chosen', 'named', 'named', null, null, null, null];
    const report = reportOf(hows.map((how, at) => replayed({ id: `n${at}`, how, suggestions: [suggestion('panel', 'a')], panels: ['a'] })));
    assert.match(report, /Took the suggestion: 3\/6 \(50%\) of the 6 filings where it is known \(3 took it, 1 chose by hand, 2 named it in the note\)/);
    assert.match(report, /Unknown how it was made: 4,/);
  });

  it('says how the lookup alone would have done, and nothing of it where the replay carried no ranking', () => {
    const vote = (targetId, share) => ({ targetId, targetName: `Panel ${targetId}`, share });
    const report = reportOf([
      { ...replayed({ id: 'a', suggestions: [suggestion('panel', 'a')], panels: ['a'] }), lookup: [vote('x', 0.6), vote('a', 0.4)] },
      { ...replayed({ id: 'b', suggestions: [suggestion('panel', 'b')], panels: ['b'] }), lookup: [vote('b', 1)] },
    ]);
    assert.match(report, /The lookup alone \(where the most similar notes sat\): top-1 1\/2 \(50%\), top-3 2\/2 \(100%\)/);
    assert.doesNotMatch(reportOf([replayed({ suggestions: [suggestion('panel', 'a')], panels: ['a'] })]), /The lookup alone/);
  });

  it('says it cannot tell yet, and gives no share, where every filing is unknown', () => {
    const report = reportOf([replayed({ id: 'a', suggestions: [suggestion('panel', 'a')], panels: ['a'] }), replayed({ id: 'b', how: undefined, panels: ['a'] })]);
    assert.match(report, /How the filings were made: cannot tell yet/);
    assert.doesNotMatch(report, /Took the suggestion/);
    assert.match(report, /Unknown how it was made: 2,/);
  });

  for (const { situation, text, language } of [
    { situation: 'a Dutch note', text: 'ik moet de loodgieter bellen over de ketel', language: 'Dutch' },
    { situation: 'an English note', text: 'I need to ring the plumber about the boiler', language: 'English' },
    { situation: 'a two-word note', text: 'ring plumber', language: 'unsure' },
    { situation: 'a note with no common words', text: 'boiler plumber invoice Anna', language: 'unsure' },
  ]) {
    it(`reads ${situation} as ${language}`, () => {
      assert.equal(guessLanguage(text), language);
    });
  }
});

describe('a run is bounded by what it is asked for', () => {
  /** The route as the command meets it: a listing, then replays by the ids asked. */
  function aWorkerHolding(count, { stopsAfter = Infinity } = {}) {
    const asked = [];
    let batches = 0;
    return {
      asked,
      async ask(method, path, body) {
        asked.push({ method, path, body });
        if (method === 'GET') return { notes: Array.from({ length: count }, (_, at) => ({ itemId: `n${at}` })) };
        if (batches >= stopsAfter) throw new Error('nothing answered - is the environment up, and the address right?');
        batches += 1;
        return { notes: body.noteIds.map((id) => replayed({ id, suggestions: [suggestion('panel', 'a')], panels: ['a'] })) };
      },
    };
  }

  it('scores 100 notes when no count is given', () => {
    assert.equal(readArguments(['--user', 'tenant-anna']).count, 100);
  });

  for (const argv of [['--user', 'tenant-anna', '--count', String(MOST_NOTES + 1)], ['--user', 'tenant-anna', '--count', '0'], ['--count', '5']]) {
    it(`refuses ${argv.join(' ')} before any request`, () => {
      assert.throws(() => readArguments(argv), /--count takes|--user says/);
    });
  }

  it('scores what exists and says how many, where there are fewer filings than asked', async () => {
    const worker = aWorkerHolding(37);
    const run = await scoreRun({ ask: worker.ask, user: 'tenant-anna', count: 100 });
    assert.equal(run.results.length, 37);
    const report = buildReport({ user: 'tenant-anna', commit: 'c', when: 'w', run });
    assert.match(report, /Asked for the last 100 first filings; the account has 37/);
  });

  it('says there is nothing to score, and makes no model call, where there are no filings', async () => {
    const worker = aWorkerHolding(0);
    const run = await scoreRun({ ask: worker.ask, user: 'tenant-anna', count: 100 });
    assert.equal(run.found, 0);
    assert.deepEqual(worker.asked.map((one) => one.method), ['GET']);
  });

  it('asks in three requests of 10, 10 and 5 for 25 notes', async () => {
    const worker = aWorkerHolding(25);
    await scoreRun({ ask: worker.ask, user: 'tenant-anna', count: 25 });
    const replays = worker.asked.filter((one) => one.method === 'POST');
    assert.deepEqual(replays.map((one) => one.body.noteIds.length), [10, 10, 5]);
    assert.ok(replays.every((one) => one.path === `${scoringPath('tenant-anna')}/replay`));
  });

  it('stops where the Worker stops answering, reports the notes done, and says how many were left', async () => {
    const worker = aWorkerHolding(25, { stopsAfter: 1 });
    const run = await scoreRun({ ask: worker.ask, user: 'tenant-anna', count: 25 });
    assert.equal(run.results.length, 10);
    assert.equal(run.left, 15);
    const report = buildReport({ user: 'tenant-anna', commit: 'c', when: 'w', run });
    assert.match(report, /THE RUN STOPPED: nothing answered/);
    assert.match(report, /15 notes left unscored/);
    assert.match(report, /All: top-1 10\/10/);
  });

  it('throws, and keeps no report, where the first request is refused', async () => {
    const worker = aWorkerHolding(25, { stopsAfter: 0 });
    await assert.rejects(() => scoreRun({ ask: worker.ask, user: 'tenant-anna', count: 25 }), /nothing answered/);
  });

  it('keeps the route’s limits in step with the command’s', () => {
    const route = readFileSync(new URL('../../apps/api/src/jobs/score-filings.ts', import.meta.url), 'utf8');
    assert.equal(Number(/NOTES_PER_REQUEST = (\d+)/.exec(route)?.[1]), NOTES_PER_REQUEST);
    assert.equal(Number(/MOST_NOTES_PER_RUN = (\d+)/.exec(route)?.[1]), MOST_NOTES);
  });

  it('keeps two Workspaces of one name apart in the report', () => {
    const one = { ...replayed({ id: 'a', workspace: 'Home', suggestions: [suggestion('panel', 'p1')], panels: ['p1'] }), workspaceId: '018f3a00-0000-7000-8000-00000000a1b2' };
    const other = { ...replayed({ id: 'b', workspace: 'Home', suggestions: [suggestion('panel', 'p9')], panels: ['p1'] }), workspaceId: '018f3a00-0000-7000-8000-00000000c3d4' };
    const report = buildReport({ user: 'u', commit: 'c', when: 'w', run: { asked: 2, found: 2, results: [one, other], left: 0, stoppedBecause: null } });
    assert.match(report, /Home \(00a1b2\): top-1 1\/1/);
    assert.match(report, /Home \(00c3d4\): top-1 0\/1/);
  });

  it('lists a note whose call failed as not scored, never as a miss', () => {
    const report = buildReport({
      user: 'tenant-anna',
      commit: 'c',
      when: 'w',
      run: { asked: 1, found: 1, results: [{ itemId: 'n0', status: 'not-scored', why: 'the call failed: boom' }], left: 0, stoppedBecause: null },
    });
    assert.match(report, /Misses: 0/);
    assert.match(report, /n0: the call failed: boom/);
  });
});

describe('each run keeps its own report', () => {
  const now = new Date('2026-12-02T10:05:30.000Z');

  it('names the file by the time and the commit scored', () => {
    assert.equal(nextReportName({ existing: [], commit: '8a0192fa', now }), '2026-12-02T1005Z-8a0192fa.txt');
  });

  it('gives a second run in the same minute a file of its own, and leaves the first alone', () => {
    const first = nextReportName({ existing: [], commit: '8a0192fa', now });
    const second = nextReportName({ existing: [first], commit: '8a0192fa', now });
    const third = nextReportName({ existing: [first, second], commit: '8a0192fa', now });
    assert.deepEqual([first, second, third], ['2026-12-02T1005Z-8a0192fa.txt', '2026-12-02T1005Z-8a0192fa-2.txt', '2026-12-02T1005Z-8a0192fa-3.txt']);
  });
});
