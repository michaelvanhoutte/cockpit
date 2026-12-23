//
// Unit test over scripts/lib/dependency-issue.mjs: the one issue the nightly
// dependency fixes keep ("Open one pull request a night with every fix that can
// be applied, and list the rest", issue 2420). The issue that exists and what
// the night found are handed in; each row is what gets written.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FAILED_STEPS, NOTES, decideIssue, failedStep, heldFrom, isOwnPull, isTrialPull, readMemory, renderIssue, renderPull, renderTrial, runLink, setupProblem, stuckLine } from './dependency-issue.mjs';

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
      assert.equal(failedStep({ recorded: 'token' }), 'token');
      assert.equal(failedStep({ recorded: 'main' }), 'main');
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

const REPO = 'o/r';
const fault = (name, version, date, runId = 123, line = '4') => ({ package: name, line, reason: { kind: 'at-fault', version, date, url: runLink(REPO, runId) }, partly: false });
const memoryOf = (stuck, today = '2026-12-20') => readMemory(renderIssue(stuck), { repo: REPO, today });

describe('Harness Monitor', () => {
  describe('the stuck issue is the only memory of a package at fault, and it names no alert', () => {
    it('lists the package, the version tried, the day and the failed run, and nothing else about it', () => {
      const text = stuckLine(fault('zod', '4.6.6', '2026-12-17', 9876));
      assert.equal(text, '- `zod` 4: CI failed with 4.6.6 on 2026-12-17. Run: https://github.com/o/r/actions/runs/9876');
    });

    it('reads back what it wrote, for a scoped name and a 0.x line too', () => {
      const memory = memoryOf([fault('zod', '4.6.6', '2026-12-17'), fault('@scope/pkg', '0.5.2', '2026-12-18', 5, '0.5')]);
      assert.deepEqual([...memory], [
        ['zod@4', { version: '4.6.6', date: '2026-12-17', runId: 123 }],
        ['@scope/pkg@0.5', { version: '0.5.2', date: '2026-12-18', runId: 5 }],
      ]);
    });

    it('writes the same text night after night while the list does not change', () => {
      const stuck = [fault('zod', '4.6.6', '2026-12-17'), line('glob', 'major')];
      const first = renderIssue(stuck);
      assert.deepEqual(decideIssue(issue('open', first), { stuck }), { kind: 'none' });
      assert.equal(renderIssue(stuck, []), first);
    });

    it('says in fixed sentences when the night stopped, the pull request is red or CI gave no answer', () => {
      const body = renderIssue([line('glob', 'major')], [{ kind: 'rounds' }, { kind: 'clean-red', url: 'https://github.com/o/r/actions/runs/4' }, { kind: 'no-answer' }, { kind: 'made-up' }]);
      assert.match(body, /stopped after 8 rounds of CI/);
      assert.match(body, /still red, so it was not made ready\. Run: https:\/\/github\.com\/o\/r\/actions\/runs\/4/);
      assert.match(body, /CI gave no answer in time/);
      assert.match(renderIssue([], [{ kind: 'merge-refused', url: 'https://github.com/o/r/pull/9' }]), /GitHub would not merge tonight's pull request, which is green, so it stays open\. Pull request: https:\/\/github\.com\/o\/r\/pull\/9 Merge it by hand/);
      assert.ok(!body.includes('made-up'));
      assert.deepEqual(Object.keys(NOTES).sort(), ['check-not-passed', 'clean-red', 'merge-refused', 'no-answer', 'not-ready', 'rounds']);
    });

    it('lists what was not settled without a date, since it is tried again tomorrow', () => {
      assert.match(stuckLine(line('zod', 'unsettled')), /not settled tonight, so it is tried again tomorrow/);
      assert.equal(memoryOf([line('zod', 'unsettled')]).size, 0);
    });
  });

  describe('a package at fault is not tried every night', () => {
    const memory = memoryOf([fault('zod', '4.6.6', '2026-12-17')]);
    const heldOn = (today, version) => heldFrom(memory, { repo: REPO, today })({ group: 'zod@4', version });

    for (const row of [
      { situation: 'the same version, 6 days later', today: '2026-12-23', version: '4.6.6', held: true },
      { situation: 'the same version, 7 days later', today: '2026-12-24', version: '4.6.6', held: false },
      { situation: 'a newer fixing version, the next day', today: '2026-12-18', version: '4.6.7', held: false },
      { situation: 'an older version than the one that failed', today: '2026-12-18', version: '4.6.5', held: true },
    ]) {
      it(row.situation, () => assert.equal(heldOn(row.today, row.version) !== null, row.held));
    }

    it('keeps the memory as it was while it is held, so the list does not move', () => {
      assert.deepEqual(heldOn('2026-12-20', '4.6.6'), { kind: 'at-fault', version: '4.6.6', date: '2026-12-17', url: runLink(REPO, 123) });
    });

    it('does not hold a package line it knows nothing of', () => {
      assert.equal(heldFrom(memory, { repo: REPO, today: '2026-12-18' })({ group: 'hono@4', version: '4.6.6' }), null);
    });
  });

  describe('an issue edited by hand is data, and one that cannot be read means every package is tried again', () => {
    const wrap = (...lines) => `<!-- dependency-fixes -->\nintro\n\n<!-- list -->\n${lines.join('\n')}\n<!-- /list -->\n`;
    const good = '- `zod` 4: CI failed with 4.6.6 on 2026-12-17. Run: https://github.com/o/r/actions/runs/9';
    const read = (body) => readMemory(body, { repo: REPO, today: '2026-12-20' });

    it('reads a good line', () => assert.equal(read(wrap(good)).size, 1));

    for (const row of [
      { situation: 'a version that is not one', line: good.replace('4.6.6', 'banana') },
      { situation: 'a day that does not exist', line: good.replace('2026-12-17', '2026-02-31') },
      { situation: 'a day in the future', line: good.replace('2026-12-17', '2027-01-01') },
      { situation: 'a link to another repository', line: good.replace('o/r', 'someone/else') },
      { situation: 'a link that is not a run', line: good.replace('actions/runs/9', 'pull/9') },
      { situation: 'a package name that is not one', line: good.replace('`zod`', '`zod; rm -rf`') },
      { situation: 'a line cut in half', line: '- `zod` 4: CI failed with 4.6.6' },
      { situation: 'text added after the link', line: `${good} and more` },
    ]) {
      it(`${row.situation}: nothing is remembered, not even the good lines beside it`, () => {
        assert.equal(read(wrap(good.replace('zod', 'hono'), row.line)).size, 0);
      });
    }

    it('a package listed twice: nothing is remembered', () => assert.equal(read(wrap(good, good)).size, 0));
    it('a list whose markers were removed: nothing is remembered', () => assert.equal(read('<!-- dependency-fixes -->\n' + good).size, 0));
    it('no issue at all: nothing is remembered', () => assert.equal(read(undefined).size, 0));
    it('reads Windows line ends', () => assert.equal(read(wrap(good).replaceAll('\n', '\r\n')).size, 1));
  });

  describe('the draft pull request smaller sets are tried on is told from the night’s own', () => {
    const own = { head: { ref: 'dependency-fixes/trial', repo: { full_name: REPO } }, body: renderTrial({ date: '2026-12-17' }) };

    it('is own, by its marker, and is the trial one by its branch', () => {
      assert.equal(isOwnPull(own, REPO), true);
      assert.equal(isTrialPull(own), true);
      assert.equal(isTrialPull({ head: { ref: 'dependency-fixes/2026-12-17' } }), false);
    });

    it('says in its own text that it never merges', () => assert.match(renderTrial({ date: '2026-12-17' }), /never merges/));
  });
});