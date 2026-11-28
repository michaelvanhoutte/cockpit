import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { issueOfPullRequest } from './issue-run.mjs';
import { fromRest } from './rest-pull-request.mjs';

/** A pull request as REST returns it. */
const rest = (over = {}) => ({
  number: 7,
  head: { ref: 'github-issue-12' },
  base: { ref: 'main' },
  state: 'open',
  created_at: '2026-11-01T10:00:00Z',
  merged_at: null,
  closed_at: null,
  body: '',
  ...over,
});

describe('pnpm cost:issue reads a REST pull request as it read a gh pr list row', () => {
  const closes = (body, base = 'main') => fromRest(rest({ body, base: { ref: base } })).closingIssuesReferences.map((r) => r.number);

  it('into main, body "Closes #12": 12', () => {
    assert.deepEqual(closes('Closes #12'), [12]);
    assert.equal(issueOfPullRequest(fromRest(rest({ body: 'Closes #12' }))), 12);
  });

  it('into main, "fixes: #3" in any case, or "Resolved #4": 3, 4', () => {
    assert.deepEqual(closes('FIXES: #3\n\nResolved #4'), [3, 4]);
  });

  it('into main, only "Part of #5": none from closing, 5 from Part of as today', () => {
    const pr = fromRest(rest({ body: 'Part of #5' }));
    assert.deepEqual(pr.closingIssuesReferences, []);
    assert.equal(issueOfPullRequest(pr), 5);
  });

  it('into a feature branch, body "Closes #12": none from closing', () => {
    assert.deepEqual(closes('Closes #12', 'feature'), []);
  });

  it('the keyword needs whitespace or a colon before the reference', () => {
    assert.deepEqual(closes('closes#9 and fixed-#8'), []);
    assert.deepEqual(closes('closes:#9'), [9]);
  });

  it('this repository’s owner/repo#N and issue URL close too, another repository’s do not', () => {
    assert.deepEqual(closes('Closes michaelvanhoutte/cockpit#6, fixes https://github.com/michaelvanhoutte/cockpit/issues/7, closes other/repo#8'), [6, 7]);
  });

  it('a word that only ends in a keyword closes nothing', () => {
    assert.deepEqual(closes('This will disclose #9'), []);
  });

  const states = [
    { situation: 'merged', over: { state: 'closed', merged_at: '2026-11-02T10:00:00Z', closed_at: '2026-11-02T10:00:00Z' }, state: 'MERGED', mergedAt: '2026-11-02T10:00:00Z', closedAt: '2026-11-02T10:00:00Z' },
    { situation: 'closed unmerged', over: { state: 'closed', closed_at: '2026-11-03T10:00:00Z' }, state: 'CLOSED', mergedAt: null, closedAt: '2026-11-03T10:00:00Z' },
    { situation: 'open', over: {}, state: 'OPEN', mergedAt: null, closedAt: null },
  ];
  for (const { situation, over, state, mergedAt, closedAt } of states) {
    it(`${situation}: state, merged and closed times as gh pr list gave them`, () => {
      const pr = fromRest(rest(over));
      assert.deepEqual([pr.number, pr.headRefName, pr.baseRefName, pr.state, pr.createdAt, pr.mergedAt, pr.closedAt], [7, 'github-issue-12', 'main', state, '2026-11-01T10:00:00Z', mergedAt, closedAt]);
    });
  }
});
