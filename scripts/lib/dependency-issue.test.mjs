//
// Unit test over scripts/lib/dependency-issue.mjs: the one issue the nightly
// dependency fixes keep ("Open one pull request a night with every fix that can
// be applied, and list the rest", issue 2420). The issue that exists and what
// the night found are handed in; each row is what gets written.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FAILED_STEPS, decideIssue, failedStep, isOwnPull, renderIssue, renderPull, setupProblem } from './dependency-issue.mjs';

const line = (name, kind, extra = {}) => ({ package: name, line: '7', reason: { kind, ...extra }, partly: false });
const STUCK = [line('undici', 'patched', { detail: 'wrangler@4.128.0' }), line('glob', 'major')];
const issue = (state, body) => ({ number: 5, state, body });

describe('Harness Monitor', () => {
  describe('the dependency fixes issue says what is stuck, and only that', () => {
    it('opens one issue when nothing was stuck and now something is', () => {
      const action = decideIssue(null, { stuck: STUCK });
      assert.equal(action.kind, 'create');
      assert.match(action.body, /`undici` 7: `wrangler@4.128.0` is patched at one exact version/);
      assert.match(action.body, /`glob` 7: only a new major version has the fix/);
    });

    it('writes nothing when the list is the same as last night', () => {
      assert.deepEqual(decideIssue(issue('open', renderIssue(STUCK)), { stuck: STUCK }), { kind: 'none' });
    });

    it('edits the same issue when the list changed', () => {
      const action = decideIssue(issue('open', renderIssue(STUCK)), { stuck: [STUCK[1]] });
      assert.equal(action.kind, 'edit');
      assert.equal(action.number, 5);
      assert.doesNotMatch(action.body, /undici/);
    });

    it('closes it when the list is empty, and leaves a closed one alone', () => {
      assert.equal(decideIssue(issue('open', renderIssue(STUCK)), { stuck: [] }).kind, 'close');
      assert.deepEqual(decideIssue(issue('closed', renderIssue([])), { stuck: [] }), { kind: 'none' });
      assert.deepEqual(decideIssue(null, { stuck: [] }), { kind: 'none' });
    });

    it('reopens the same issue when something gets stuck again later', () => {
      const action = decideIssue(issue('closed', renderIssue([])), { stuck: STUCK });
      assert.deepEqual([action.kind, action.number, action.reopen], ['edit', 5, true]);
    });

    it('says a package is partly stuck when only one of its copies could move', () => {
      assert.match(renderIssue([{ ...STUCK[0], partly: true }]), /`undici` 7 \(partly stuck\)/);
    });

    it('names no vulnerability and no severity, whatever the reason', () => {
      const every = ['patched', 'major', 'no-fix', 'companion', 'parent'].map((kind) => line('somepackage', kind, { detail: 'other' }));
      const text = [renderIssue(every), decideIssue(null, { failed: { step: 'alerts', runUrl: 'https://github.com/o/r/actions/runs/1' } }).body, ...Object.keys(FAILED_STEPS).map((step) => decideIssue(null, { failed: { step } }).body)].join('\n');
      assert.doesNotMatch(text, /vulnerab|severity|critical|\bhigh\b|medium|\blow\b|GHSA|CVE|advisory/i);
    });
  });

  describe('a dependency fixes night that failed says so and closes nothing', () => {
    it('opens the issue with the failure when there is none', () => {
      const action = decideIssue(null, { failed: { step: 'alerts', runUrl: 'https://github.com/o/r/actions/runs/9' } });
      assert.equal(action.kind, 'create');
      assert.match(action.body, /The last night failed/);
      assert.match(action.body, /open alerts could not be read/);
      assert.match(action.body, /actions\/runs\/9/);
    });

    it('keeps last night’s list under the failure, and the issue open', () => {
      const action = decideIssue(issue('open', renderIssue(STUCK)), { failed: { step: 'registry' } });
      assert.equal(action.kind, 'edit');
      assert.match(action.body, /The last night failed/);
      assert.match(action.body, /`glob` 7: only a new major version/);
    });

    it('says only which step failed, from a fixed list, whatever the error said', () => {
      const body = decideIssue(null, { failed: { step: 'GitHub answered 403: @octocat ghp_secret', message: 'GitHub answered 403: @octocat ghp_secret' } }).body;
      assert.match(body, /the job stopped for another reason/);
      assert.doesNotMatch(body, /403|octocat|ghp_/);
      for (const step of Object.keys(FAILED_STEPS)) assert.match(decideIssue(null, { failed: { step } }).body, new RegExp(FAILED_STEPS[step].slice(0, 20)));
    });

    it('takes the step from what the job wrote down, else from the workflow’s own steps', () => {
      assert.equal(failedStep({ recorded: 'resolve' }), 'resolve');
      assert.equal(failedStep({ recorded: 'junk\n@someone', setup: 'failure' }), 'setup');
      assert.equal(failedStep({ token: 'failure' }), 'token');
      assert.equal(failedStep({}), 'other');
    });

    it('reopens a closed issue, so the failure is seen', () => {
      const action = decideIssue(issue('closed', renderIssue([])), { failed: { step: 'other' } });
      assert.equal(action.reopen, true);
    });

    it('a good night after it clears the failure', () => {
      const failed = decideIssue(issue('open', renderIssue(STUCK)), { failed: { step: 'other' } }).body;
      assert.doesNotMatch(decideIssue(issue('open', failed), { stuck: STUCK }).body, /failed/);
    });
  });

  describe('the dependency fixes pull request lists what moved and names no alert', () => {
    it('shows each package with the versions it left and took', () => {
      const text = renderPull([{ name: 'hono', line: '4', from: ['4.13.1'], to: ['4.13.16'] }], { date: '2026-12-17' });
      assert.match(text, /\| `hono` 4 \| 4\.13\.1 \| 4\.13\.16 \|/);
      assert.doesNotMatch(text, /vulnerab|severity|GHSA|CVE/i);
    });
  });

  describe('a dependency fixes night closes only a pull request it opened itself', () => {
    const own = { head: { ref: 'dependency-fixes/2026-12-16', repo: { full_name: 'o/r' } }, body: renderPull([], { date: '2026-12-16' }) };

    it('takes one from its branch with its marker in the text', () => {
      assert.equal(isOwnPull(own, 'o/r'), true);
    });

    it('leaves alone a person’s pull request on a branch with the same prefix', () => {
      assert.equal(isOwnPull({ ...own, body: 'my own change' }, 'o/r'), false);
    });

    it('leaves alone another branch, and a pull request from a fork', () => {
      assert.equal(isOwnPull({ ...own, head: { ...own.head, ref: 'feature/x' } }, 'o/r'), false);
      assert.equal(isOwnPull({ ...own, head: { ...own.head, repo: { full_name: 'someone/r' } } }, 'o/r'), false);
    });
  });

  describe('the dependency fixes say what to set up when the GitHub App is missing', () => {
    it('names what is missing and where to read how', () => {
      assert.match(setupProblem({ appId: '', appKey: 'x' }), /DEPENDENCY_FIXES_APP_ID is missing/);
      assert.match(setupProblem({ appId: '1', appKey: '' }), /DEPENDENCY_FIXES_APP_KEY is missing/);
      assert.match(setupProblem({ appId: '', appKey: '' }), /APP_ID and the secret DEPENDENCY_FIXES_APP_KEY are missing/);
      assert.match(setupProblem({ appId: '', appKey: '' }), /docs\/deployment\.md/);
    });

    it('says nothing when both are set', () => {
      assert.equal(setupProblem({ appId: '1', appKey: 'k' }), null);
    });
  });
});
