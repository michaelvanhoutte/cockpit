//
// Unit test over scripts/lib/dependency-merge.mjs: when the nightly dependency
// fixes may merge their own pull request ("Merge the green pull request, then
// switch off Dependabot's own", issue 2422). A pull request as GitHub shows it
// goes in as plain data; only the night's own, at the commit it made, may merge.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { TRIAL_BRANCH } from './dependency-issue.mjs';
import { isOurMerge, judge, viewOf } from './dependency-merge.mjs';

const REPO = 'o/r';
const BRANCH = 'dependency-fixes/2026-12-17';
const raw = (over = {}) => ({ state: 'open', merged: false, draft: false, body: '<!-- dependency-fixes -->', user: { login: 'app[bot]' }, base: { ref: 'main' }, head: { ref: BRANCH, sha: 'abc', repo: { full_name: REPO } }, ...over });
const view = (over = {}, extra = {}) => ({ ...viewOf({ pull: raw(over), repo: REPO, main: 'm1', unresolved: false }), ...extra });
const expected = { sha: 'abc', branch: BRANCH, author: 'app[bot]' };

describe('Harness Monitor', () => {
  describe('the nightly dependency fixes merge only a pull request they opened tonight, at the commit they made', () => {
    it('the night’s own, at its commit', () => {
      assert.deepEqual(judge(view(), expected), { ok: true });
    });

    for (const row of [
      { situation: 'merged by hand', over: { state: 'closed', merged: true }, why: 'merged' },
      { situation: 'closed by hand', over: { state: 'closed' }, why: 'closed' },
      { situation: 'a pull request from a fork', over: { head: { ref: BRANCH, sha: 'abc', repo: { full_name: 'evil/r' } } }, why: 'not-ours' },
      { situation: 'a body without the job’s marker', over: { body: 'hello' }, why: 'not-ours' },
      { situation: 'opened by another account', over: { user: { login: 'someone' } }, why: 'not-ours' },
      { situation: 'a pull request retargeted at another branch', over: { base: { ref: 'release' } }, why: 'not-ours' },
      { situation: 'a pull request whose base was not read', over: { base: undefined }, why: 'not-ours' },
      { situation: 'a pull request whose opener was not read', over: { user: undefined }, why: 'not-ours' },
      { situation: 'the trial draft', over: { head: { ref: TRIAL_BRANCH, sha: 'abc', repo: { full_name: REPO } } }, why: 'not-ours' },
      { situation: 'a push after CI passed', over: { head: { ref: BRANCH, sha: 'def', repo: { full_name: REPO } } }, why: 'head-moved' },
      { situation: 'a draft', over: { draft: true }, why: 'draft' },
    ]) {
      it(`${row.situation} is not merged`, () => {
        assert.deepEqual(judge(view(row.over), expected), { ok: false, why: row.why });
      });
    }

    it('nobody known to have opened it: not merged, even where the pull request has an opener', () => {
      assert.deepEqual(judge(view(), { sha: 'abc', branch: BRANCH }), { ok: false, why: 'not-ours' });
    });

    it('an unresolved conversation is not merged', () => {
      assert.deepEqual(judge(view({}, { unresolved: true }), expected), { ok: false, why: 'conversation' });
    });
  });

  describe('main brought into the branch counts as the night’s only when it is the commit the night made and the main it saw', () => {
    it('two parents, the night’s commit and that main, in either order', () => {
      assert.equal(isOurMerge({ parents: ['ours', 'main'] }, { ours: 'ours', main: 'main' }), true);
      assert.equal(isOurMerge({ parents: ['main', 'ours'] }, { ours: 'ours', main: 'main' }), true);
    });

    it('another main, a third parent, a person’s commit, or nothing', () => {
      assert.equal(isOurMerge({ parents: ['ours', 'newer'] }, { ours: 'ours', main: 'main' }), false);
      assert.equal(isOurMerge({ parents: ['ours', 'main', 'x'] }, { ours: 'ours', main: 'main' }), false);
      assert.equal(isOurMerge({ parents: ['ours'] }, { ours: 'ours', main: 'main' }), false);
      assert.equal(isOurMerge(undefined, { ours: 'ours', main: 'main' }), false);
    });
  });
});
