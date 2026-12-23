//
// Unit test over scripts/lib/dependency-night.mjs: the order of one night of the
// dependency fixes, with every outside call handed in and recorded ("Open one
// pull request a night with every fix that can be applied, and list the rest",
// issue 2420). The rows are what reaches GitHub, and when.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { missingPorts, reportFailure, runNight } from './dependency-night.mjs';
import { NightError, TRIAL_BRANCH, readMemory, runLink } from './dependency-issue.mjs';
import { MOST_ROUNDS } from './dependency-search.mjs';

const LOCK = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      hono:
        specifier: ^4.0.0
        version: 4.1.0

packages:

  hono@4.1.0:
    resolution: {integrity: sha512-x}

snapshots:

  hono@4.1.0: {}
`;
const FIXED = LOCK.replaceAll('4.1.0', '4.2.0');
const WORKSPACE = 'packages:\n  - apps/*\n';
const ALERT = { number: 1, package: 'hono', range: '< 4.2.0', fixed: '4.2.0', severity: 'medium' };
const registry = async () => ({ versions: { '4.2.0': {}, '4.1.0': {} }, time: { '4.2.0': '2026-01-01T00:00:00Z' } });

/** Ports over plain data, and the order every write to GitHub happened in. */
function night({ alerts = [ALERT], open = [], issue = null, resolved = FIXED, failAlerts = false, failRegistry = false } = {}) {
  const calls = [];
  const github = {
    openPulls: async () => open,
    closePull: async (number) => calls.push(`close pull ${number}`),
    publish: async ({ files }) => {
      calls.push(`open pull with ${files.map((file) => file.path).join(', ')}`);
      return { url: 'https://github.com/o/r/pull/9' };
    },
    findIssue: async () => issue,
    writeIssue: async (action) => calls.push(`issue ${action.kind}`),
  };
  const ports = {
    readAlerts: async () => {
      if (failAlerts) throw new Error('the alerts could not be read: GitHub answered 502');
      return alerts;
    },
    readWorkspace: async () => ({ lockfile: LOCK, workspace: WORKSPACE }),
    registry: async (name) => {
      if (failRegistry) throw new Error(`the npm registry answered 503 for ${name}`);
      return registry(name);
    },
    resolve: async () => ({ lockfile: resolved, files: [] }),
    now: () => Date.parse('2026-12-17T04:17:00Z'),
    github,
  };
  return { ports, calls };
}

describe('Harness Monitor', () => {
  describe('a dependency fixes night that goes wrong changes nothing and says so', () => {
    it('writes nothing to GitHub when the alerts cannot be read', async () => {
      const { ports, calls } = night({ failAlerts: true, open: [{ number: 4 }] });
      await assert.rejects(runNight({ ports, date: '2026-12-17' }), /alerts could not be read/);
      assert.deepEqual(calls, []);
    });

    it('writes nothing to GitHub when the npm registry does not answer', async () => {
      const { ports, calls } = night({ failRegistry: true, open: [{ number: 4 }] });
      await assert.rejects(runNight({ ports, date: '2026-12-17' }), /npm registry answered 503/);
      assert.deepEqual(calls, []);
    });

    it('says which step failed, so the public issue can name it without the error’s own text', async () => {
      await assert.rejects(runNight({ ports: night({ failAlerts: true }).ports, date: '2026-12-17' }), (error) => error.step === 'alerts');
      await assert.rejects(runNight({ ports: night({ failRegistry: true }).ports, date: '2026-12-17' }), (error) => error.step === 'registry');
      const resolving = night();
      resolving.ports.resolve = async () => { throw new Error('pnpm said something with @someone in it'); };
      await assert.rejects(runNight({ ports: resolving.ports, date: '2026-12-17' }), (error) => error.step === 'resolve');
      const publishing = night();
      publishing.ports.github.publish = async () => { throw new Error('git push failed'); };
      await assert.rejects(runNight({ ports: publishing.ports, date: '2026-12-17' }), (error) => error.step === 'publish');
      const writing = night({ resolved: LOCK });
      writing.ports.github.writeIssue = async () => { throw new Error('403'); };
      await assert.rejects(runNight({ ports: writing.ports, date: '2026-12-17' }), (error) => error.step === 'issue');
    });

    it('the failure goes into the issue, which is never closed by it', async () => {
      const { ports, calls } = night({ issue: { number: 3, state: 'open', body: '<!-- dependency-fixes -->\n<!-- list -->\n- x\n<!-- /list -->' } });
      const action = await reportFailure({ github: ports.github, failed: { step: 'alerts' } });
      assert.equal(action.kind, 'edit');
      assert.deepEqual(calls, ['issue edit']);
    });
  });

  describe('a dependency fixes night starts over from today’s alerts', () => {
    it('closes last night’s pull request, then opens today’s', async () => {
      const { ports, calls } = night({ open: [{ number: 4 }] });
      const outcome = await runNight({ ports, date: '2026-12-17' });
      assert.deepEqual(calls, ['close pull 4', 'open pull with pnpm-lock.yaml']);
      assert.equal(outcome.pull.url, 'https://github.com/o/r/pull/9');
      assert.deepEqual(outcome.moves.map((move) => `${move.name} ${move.from} -> ${move.to}`), ['hono 4.1.0 -> 4.2.0']);
    });

    it('opens none when nothing could be applied, and the issue lists why', async () => {
      const { ports, calls } = night({ resolved: LOCK });
      const outcome = await runNight({ ports, date: '2026-12-17' });
      assert.deepEqual(calls, ['issue create']);
      assert.equal(outcome.pull, null);
      assert.deepEqual(outcome.stuck.map((line) => line.package), ['hono']);
    });

    it('opens none and closes the issue when there are no open alerts', async () => {
      const { ports, calls } = night({ alerts: [], open: [{ number: 4 }], issue: { number: 3, state: 'open', body: '<!-- dependency-fixes -->\n<!-- list -->\n- x\n<!-- /list -->' } });
      await runNight({ ports, date: '2026-12-17' });
      assert.deepEqual(calls, ['close pull 4', 'issue close']);
    });

    it('opens a pull request and writes no issue when everything was fixed', async () => {
      const { ports, calls } = night();
      await runNight({ ports, date: '2026-12-17' });
      assert.deepEqual(calls, ['open pull with pnpm-lock.yaml']);
    });

    it('a dry run reads and plans and writes nothing', async () => {
      const { ports, calls } = night({ open: [{ number: 4 }] });
      delete ports.github;
      const outcome = await runNight({ ports, date: '2026-12-17' });
      assert.deepEqual(calls, []);
      assert.equal(outcome.moves.length, 1);
    });
  });
});

// A night with many packages, where CI is a function of what the lockfile holds. Each package `p` is at 1.0.0
// with an alert fixed in 1.0.1; the lockfile text says which are fixed, and CI is red where `faulty` holds.
const REPO = 'o/r';
const DATE = '2026-12-17';
const WORLD_WORKSPACE = 'packages:\n  - apps/*\n';
const lockWith = (names, fixed) => `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
${names.map((name) => `      ${name}:\n        specifier: ^1.0.0\n        version: ${fixed.has(name) ? '1.0.1' : '1.0.0'}`).join('\n')}

packages:

${names.map((name) => `  ${name}@${fixed.has(name) ? '1.0.1' : '1.0.0'}:\n    resolution: {integrity: sha512-x}`).join('\n\n')}

snapshots:

${names.map((name) => `  ${name}@${fixed.has(name) ? '1.0.1' : '1.0.0'}: {}`).join('\n')}
`;
const fixedOf = (text) => new Set([...text.matchAll(/^ {2}([\w-]+)@1\.0\.1:/gm)].map((match) => match[1]));

/** Everything a night reaches, over plain data; `calls` is the order GitHub was written to in. */
function world({ names = ['alpha', 'beta', 'gamma', 'delta', 'zod', 'epsilon'], faulty = (fixed) => fixed.has('zod'), open = [], issue = null, main = { red: false }, answer, failTrial = false, failReady = false, readyError, resolves, views = [], bring = 'ok', mergeAnswer = { merged: true }, solid = true, checks = () => ({ passed: true }) } = {}) {
  const calls = [];
  const published = new Map();
  const state = { next: 0, waits: 0, resolves: [], marked: [], views: 0, head: new Map(), mergedAt: [], kinds: new Map(), asked: [], checked: [] };
  const alerts = names.map((name, index) => ({ number: index + 1, package: name, range: '< 1.0.1', fixed: '1.0.1', severity: 'high' }));
  const github = {
    openPulls: async () => open,
    closePull: async (number) => calls.push(`close ${number}`),
    publish: async ({ kind, files, draft, existing }) => {
      state.next += 1;
      const sha = `sha${state.next}`;
      const text = files.find((file) => file.path === 'pnpm-lock.yaml').text;
      published.set(sha, text);
      state.kinds.set(sha, kind);
      const number = kind === 'trial' ? (existing ?? 100) : kind === 'clean' ? 200 : 300;
      state.head.set(number, sha);
      calls.push(`${existing ? 'push to' : 'open'} ${kind}${draft ? ' draft' : ''} #${number} with ${fixedOf(text).size} fixed`);
      return { url: `https://github.com/${REPO}/pull/${number}`, number, sha, base: 'main0', author: 'the-app[bot]' };
    },
    markReady: async (number) => {
      if (failReady) throw readyError ?? new Error('GitHub would not mark the pull request ready');
      state.marked.push(number);
      calls.push(`ready ${number}`);
    },
    findIssue: async () => issue,
    writeIssue: async (action) => calls.push(`issue ${action.kind}`),
    // The pull request as GitHub shows it: `views[n]` is laid over the n-th look (the last one keeps holding).
    viewPull: async (number) => {
      const over = views[Math.min(state.views, views.length - 1)] ?? {};
      state.views += 1;
      return { open: true, merged: false, draft: false, own: true, author: 'the-app[bot]', base: 'main', branch: `dependency-fixes/${DATE}`, unresolved: false, main: 'main0', sha: state.head.get(number), ...over };
    },
    updateBranch: async ({ number, expected, main }) => {
      calls.push(`update #${number} from ${expected} with ${main}`);
      if (bring !== 'ok') return {};
      state.next += 1;
      const sha = `sha${state.next}`;
      published.set(sha, published.get(expected));
      state.kinds.set(sha, state.kinds.get(expected));
      state.head.set(number, sha);
      return { sha };
    },
    merge: async ({ number, sha, method }) => {
      calls.push(`merge #${number} at ${sha} by ${method}`);
      state.mergedAt.push(sha);
      if (mergeAnswer instanceof Error) throw mergeAnswer;
      return mergeAnswer;
    },
    ci: {
      wait: async ({ sha, after = 0, branch }) => {
        state.waits += 1;
        state.asked.push({ sha, branch });
        if (failTrial && published.get(sha) && fixedOf(published.get(sha)).size < names.length && state.waits > 2) throw new Error('GitHub answered 502');
        const custom = answer?.({ sha, text: published.get(sha), waits: state.waits });
        const result = custom ?? { answer: faulty(fixedOf(published.get(sha))) ? 'red' : 'green' };
        calls.push(`wait ${sha}: ${result.answer}`);
        return { detail: '', solid: result.answer === 'green' && solid, runId: 5000 + state.waits, attempt: after + 1, ...result };
      },
      checks: async ({ sha }) => {
        state.checked.push(sha);
        return checks(sha);
      },
      rerun: async ({ sha, branch }) => {
        state.asked.push({ sha, branch });
        calls.push(`rerun ${sha}`);
      },
    },
  };
  const ports = {
    readAlerts: async () => alerts,
    readWorkspace: async () => ({ lockfile: lockWith(names, new Set()), workspace: WORLD_WORKSPACE }),
    registry: async () => ({ versions: { '1.0.0': {}, '1.0.1': {} }, time: { '1.0.1': '2026-01-01T00:00:00Z' } }),
    resolve: async (plan) => {
      state.resolves.push(plan.forced.map((entry) => entry.name));
      return resolves?.(plan) ?? { lockfile: lockWith(names, new Set(plan.forced.map((entry) => entry.name))), files: [] };
    },
    now: () => Date.parse('2026-12-17T04:17:00Z'),
    mainIsRed: async () => main,
    github,
  };
  return { ports, calls, published, state, github };
}
const tonight = (w) => runNight({ ports: w.ports, date: DATE, repo: REPO });

describe('Harness Monitor', () => {
  describe('a dependency fixes night with a package that breaks CI ends in a green pull request without it', () => {
    it('one whole night: zod is at fault, and what would be opened, closed and written is the clean pull request, the closed ones and the issue', async () => {
      const w = world();
      const outcome = await tonight(w);
      assert.deepEqual(w.calls.filter((call) => !call.startsWith('wait')), [
        'open pull #300 with 6 fixed',
        'rerun sha1',
        'open trial draft #100 with 3 fixed',
        'push to trial draft #100 with 4 fixed',
        'push to trial draft #100 with 5 fixed',
        'close 300',
        'open clean draft #200 with 5 fixed',
        'ready 200',
        'merge #200 at sha5 by squash',
        'close 100',
        'issue create',
      ]);
      // 1 first, 1 again, 3 on the draft (zod is the fifth of six units), 1 clean: 6 of 8.
      assert.equal(outcome.rounds, 6);
      assert.deepEqual(outcome.closed, [300]);
      assert.equal(outcome.pull.ready, true);
      assert.deepEqual(outcome.moves.map((move) => move.name), ['alpha', 'beta', 'delta', 'epsilon', 'gamma']);
      assert.deepEqual(outcome.stuck.map((line) => [line.package, line.reason.kind, line.reason.version]), [['zod', 'at-fault', '1.0.1']]);
      const body = outcome.issue.body;
      assert.match(body, /- `zod` 1: CI failed with 1\.0\.1 on 2026-12-17\. Run: https:\/\/github\.com\/o\/r\/actions\/runs\/\d+/);
      assert.doesNotMatch(body, /high|severity|GHSA|CVE/);
    });

    it('the clean pull request is made of the set that was shown green, resolved from the original lockfile', async () => {
      const w = world();
      await tonight(w);
      assert.deepEqual([...w.state.resolves.at(-1)].sort(), ['alpha', 'beta', 'delta', 'epsilon', 'gamma']);
      assert.ok(w.state.resolves.every((names) => !(names.includes('zod') && names.length < 5)));
      const clean = [...w.published.values()].at(-1);
      assert.deepEqual([...fixedOf(clean)].sort(), ['alpha', 'beta', 'delta', 'epsilon', 'gamma']);
    });

    it('red once and green when run again: nothing is split and nothing is listed', async () => {
      let reds = 0;
      const w = world({ answer: () => (reds++ === 0 ? { answer: 'red' } : { answer: 'green' }) });
      const outcome = await tonight(w);
      assert.deepEqual(w.calls, ['open pull #300 with 6 fixed', 'wait sha1: red', 'rerun sha1', 'wait sha1: green', 'merge #300 at sha1 by squash']);
      assert.deepEqual(outcome.stuck, []);
      assert.equal(outcome.rounds, 2);
      assert.equal(outcome.pull.number, 300);
    });

    it('green the first time: one round, and the job merges it', async () => {
      const w = world({ faulty: () => false });
      const outcome = await tonight(w);
      assert.equal(outcome.rounds, 1);
      assert.deepEqual(w.calls, ['open pull #300 with 6 fixed', 'wait sha1: green', 'merge #300 at sha1 by squash']);
      assert.deepEqual(outcome.merge, { merged: true });
    });

    it('the clean pull request is red: it is not made ready, and the issue says so with the run', async () => {
      const w = world({ answer: ({ text, waits }) => (fixedOf(text).has('zod') || waits === 6 ? { answer: 'red' } : { answer: 'green' }) });
      const outcome = await tonight(w);
      assert.equal(outcome.pull.ready, false);
      assert.deepEqual(w.state.marked, []);
      assert.match(outcome.issue.body, /still red, so it was not made ready\. Run: https:\/\/github\.com\/o\/r\/actions\/runs\/\d+/);
    });

    it('GitHub will not make the green clean pull request ready: it stays a draft, the packages at fault are still written, and the issue says to do it by hand', async () => {
      const w = world({ failReady: true });
      const outcome = await tonight(w);
      assert.equal(outcome.pull.ready, false);
      assert.ok(w.calls.includes('close 100'));
      assert.deepEqual(w.calls.filter((call) => call.startsWith('issue')), ['issue create']);
      assert.match(outcome.issue.body, /is green, but GitHub would not make it ready\. Pull request: https:\/\/github\.com\/o\/r\/pull\/200 Mark it ready by hand; tomorrow's run closes it\./);
      assert.match(outcome.issue.body, /- `zod` 1: CI failed with/);
    });

    it('the App’s token cannot be made when the pull request is to be made ready: the night fails on that, as a setup problem, and does not say it is GitHub', async () => {
      const w = world({ failReady: true, readyError: new NightError('token', 'GitHub answered 401') });
      await assert.rejects(tonight(w), (error) => error.step === 'token');
    });

    it('every package at fault: no clean pull request, the red one is closed and all are listed', async () => {
      const w = world({ names: ['alpha', 'beta', 'gamma'], faulty: (fixed) => fixed.size > 0 });
      const outcome = await tonight(w);
      assert.equal(outcome.pull, null);
      assert.ok(w.calls.includes('close 300'));
      assert.ok(!w.calls.some((call) => call.includes('clean')));
      assert.deepEqual(outcome.stuck.map((line) => line.reason.kind), Array(3).fill('at-fault'));
    });

    it('one package in the set, and it is at fault: no second search, and nothing opened', async () => {
      const w = world({ names: ['zod'] });
      const outcome = await tonight(w);
      assert.equal(outcome.rounds, 2);
      assert.equal(outcome.pull, null);
      assert.deepEqual(outcome.stuck.map((line) => line.package), ['zod']);
    });
  });

  describe('a dependency fixes night ends, and leaves nothing half done', () => {
    const many = Array.from({ length: 40 }, (_, index) => `pkg${String(index).padStart(2, '0')}`);

    it('8 rounds at most, whatever is at fault: what was not settled is named, and the settled ones are kept', async () => {
      const w = world({ names: many, faulty: (fixed) => ['pkg03', 'pkg11', 'pkg30'].some((name) => fixed.has(name)) });
      const outcome = await tonight(w);
      assert.ok(outcome.rounds <= MOST_ROUNDS, `used ${outcome.rounds}`);
      assert.equal(w.state.waits, outcome.rounds);
      assert.equal(outcome.rounds, MOST_ROUNDS);
      assert.ok(outcome.stuck.every((line) => line.reason.kind === 'unsettled'));
      assert.equal(outcome.stuck.length + outcome.moves.length, 40);
      assert.ok(outcome.moves.length > 0);
      assert.match(outcome.issue.body, /stopped after 8 rounds/);
    });

    it('a round of CI that gives no answer is never a package at fault', async () => {
      const w = world({ answer: ({ text, waits }) => (waits >= 4 ? { answer: 'none', detail: 'cancelled' } : fixedOf(text).has('zod') ? { answer: 'red' } : { answer: 'green' }) });
      const outcome = await tonight(w);
      assert.ok(outcome.stuck.every((line) => line.reason.kind !== 'at-fault'));
      assert.ok(outcome.stuck.some((line) => line.reason.kind === 'unsettled'));
      assert.match(outcome.issue.body, /CI gave no answer in time/);
    });

    it('the first round gives no answer: nothing is blamed, nothing is split, the pull request stays', async () => {
      const w = world({ answer: () => ({ answer: 'none', detail: 'never ended' }) });
      const outcome = await tonight(w);
      assert.deepEqual(w.calls, ['open pull #300 with 6 fixed', 'wait sha1: none']);
      assert.equal(outcome.merge, null);
      assert.deepEqual(outcome.stuck, []);
    });

    it('main is red at the start: no pull request, last night’s drafts are closed, and the issue says why', async () => {
      const w = world({ main: { red: true, runUrl: 'https://github.com/o/r/actions/runs/42' }, open: [{ number: 100, trial: true }, { number: 300, trial: false }] });
      const outcome = await tonight(w);
      assert.deepEqual(w.calls, ['close 100', 'issue create']);
      assert.equal(outcome.stoppedFor, 'main');
      assert.match(outcome.issue.body, /main is red, so no pull request was opened/);
      assert.match(outcome.issue.body, /runs\/42/);
    });

    it('main is red, with its reader among the GitHub ports as a real night has it: the night stops all the same', async () => {
      const w = world({ main: { red: true, runUrl: 'https://github.com/o/r/actions/runs/42' } });
      w.github.mainIsRed = w.ports.mainIsRed;
      delete w.ports.mainIsRed;
      const outcome = await tonight(w);
      assert.equal(outcome.stoppedFor, 'main');
      assert.ok(!w.calls.some((call) => call.startsWith('open')));
    });

    it('the job dies while splitting: the draft is closed anyway, nothing is written to the issue, and the step is the CI one', async () => {
      const w = world({ failTrial: true });
      await assert.rejects(tonight(w), (error) => error.step === 'ci');
      assert.ok(w.calls.includes('close 100'));
      assert.ok(!w.calls.some((call) => call.startsWith('issue')));
    });

    it('a job that was killed: the next night closes the draft and the pull request it left, and starts over', async () => {
      const w = world({ open: [{ number: 100, trial: true }, { number: 200, trial: false }] });
      await tonight(w);
      assert.deepEqual(w.calls.slice(0, 3), ['close 100', 'close 200', 'open pull #300 with 6 fixed']);
    });
  });

  describe('a package at fault is not tried every night', () => {
    const atFault = (date, version = '1.0.1') => `<!-- dependency-fixes -->\nintro\n\n<!-- list -->\n- \`zod\` 1: CI failed with ${version} on ${date}. Run: ${runLink(REPO, 77)}\n<!-- /list -->\n`;
    const nightWith = (body, today) => {
      const w = world({ issue: { number: 5, state: 'open', body }, faulty: () => false });
      return runNight({ ports: w.ports, date: today, repo: REPO }).then((outcome) => ({ outcome, w }));
    };

    it('the same version, 6 days later: left out without a round of CI, and the line does not change', async () => {
      const { outcome, w } = await nightWith(atFault('2026-12-17'), '2026-12-23');
      assert.ok(!w.state.resolves.some((names) => names.includes('zod')));
      assert.deepEqual(outcome.stuck.map((line) => line.package), ['zod']);
      assert.ok(outcome.issue.kind === 'none' || outcome.issue.body.includes('on 2026-12-17. Run'));
    });

    it('the same version, 7 days later: tried, and it passes now, so it goes in and leaves the list', async () => {
      const { outcome, w } = await nightWith(atFault('2026-12-17'), '2026-12-24');
      assert.ok(w.state.resolves.some((names) => names.includes('zod')));
      assert.deepEqual(outcome.stuck, []);
      assert.equal(outcome.issue.kind, 'close');
    });

    it('the issue was edited by hand so that it cannot be read: every package is tried again', async () => {
      const { outcome, w } = await nightWith(atFault('2026-12-20').replace('on 2026-12-20', 'on yesterday'), '2026-12-21');
      assert.ok(w.state.resolves.some((names) => names.includes('zod')));
      assert.deepEqual(outcome.stuck, []);
    });

    it('a package whose alert is gone leaves the list', async () => {
      const w = world({ issue: { number: 5, state: 'open', body: atFault('2026-12-20') }, names: ['alpha'] });
      const outcome = await runNight({ ports: w.ports, date: '2026-12-21', repo: REPO });
      assert.deepEqual(outcome.stuck, []);
      assert.equal(outcome.issue.kind, 'close');
    });

    it('what a night writes is read back by the next as the same memory', async () => {
      const w = world();
      const outcome = await tonight(w);
      const memory = readMemory(outcome.issue.body, { repo: REPO, today: '2026-12-18' });
      assert.deepEqual([...memory.keys()], ['zod@1']);
    });
  });
});
describe('Harness Monitor', () => {
  const merges = (w) => w.calls.filter((call) => call.startsWith('merge'));
  const untouched = (w) => !w.calls.some((call) => /^(merge|update|close 300|issue)/.test(call));
  const green = { faulty: () => false };

  describe('a dependency fixes night merges only a commit that passed every required check, on today’s main', () => {
    it('main has not moved: merged, by squash, at the commit CI passed', async () => {
      const w = world(green);
      const outcome = await tonight(w);
      assert.deepEqual(merges(w), ['merge #300 at sha1 by squash']);
      assert.deepEqual(outcome.merge, { merged: true });
      assert.equal(outcome.rounds, 1);
    });

    it('a required check never reported: not merged', async () => {
      const w = world({ answer: () => ({ answer: 'none', detail: 'missing' }) });
      const outcome = await tonight(w);
      assert.deepEqual(merges(w), []);
      assert.equal(outcome.merge, null);
    });

    it('a required check was skipped, which GitHub counts as passed: not merged', async () => {
      const w = world({ ...green, solid: false });
      const outcome = await tonight(w);
      assert.deepEqual(merges(w), []);
      assert.equal(outcome.merge, null);
    });

    it('main moved once: it is brought in, CI runs once more on that commit, then it merges that commit', async () => {
      const w = world({ ...green, views: [{ main: 'main1' }, { main: 'main1' }] });
      const outcome = await tonight(w);
      assert.deepEqual(w.calls, ['open pull #300 with 6 fixed', 'wait sha1: green', 'update #300 from sha1 with main1', 'wait sha2: green', 'merge #300 at sha2 by squash']);
      assert.equal(outcome.rounds, 2);
      assert.deepEqual(outcome.merge, { merged: true });
    });

    it('every wait and re-run names the branch its commit was pushed to, so only that pull request’s own run can answer', async () => {
      for (const w of [world(), world({ ...green, views: [{ main: 'main1' }, { main: 'main1' }] })]) {
        await tonight(w);
        assert.ok(w.state.asked.length >= 2);
        for (const { sha, branch } of w.state.asked) assert.equal(branch, w.state.kinds.get(sha) === 'trial' ? `dependency-fixes/trial` : `dependency-fixes/${DATE}`, sha);
      }
    });

    it('main moved again meanwhile: not merged, nothing is closed, and the next night starts over', async () => {
      const w = world({ ...green, views: [{ main: 'main1' }, { main: 'main2' }] });
      const outcome = await tonight(w);
      assert.deepEqual(merges(w), []);
      assert.equal(outcome.merge.why, 'main-moved');
      assert.ok(!w.calls.some((call) => call.startsWith('close')));
      assert.deepEqual(w.calls.filter((call) => call.startsWith('update')), ['update #300 from sha1 with main1']);
    });

    it('bringing main in conflicts: not merged, and no second round of CI', async () => {
      const w = world({ ...green, views: [{ main: 'main1' }], bring: 'conflict' });
      const outcome = await tonight(w);
      assert.deepEqual(merges(w), []);
      assert.equal(outcome.merge.why, 'not-updated');
      assert.equal(outcome.rounds, 1);
    });

    it('CI after bringing main in is red: not merged', async () => {
      const w = world({ views: [{ main: 'main1' }], answer: ({ waits }) => (waits === 2 ? { answer: 'red' } : { answer: 'green' }) });
      const outcome = await tonight(w);
      assert.deepEqual(merges(w), []);
      assert.equal(outcome.merge.why, 'not-green');
      assert.ok(!w.calls.some((call) => call.startsWith('rerun')), 'the extra round is not retried: it would use another round');
    });

    it('somebody pushed to the branch after CI passed: not merged, and nothing is written', async () => {
      const w = world({ ...green, views: [{ sha: 'a-persons-commit' }] });
      const outcome = await tonight(w);
      assert.deepEqual(merges(w), []);
      assert.equal(outcome.merge.why, 'head-moved');
      assert.ok(!w.calls.some((call) => call.startsWith('issue')));
    });

    it('somebody pushed while main was being brought in: the commit that came back is not the night’s, so it is not merged', async () => {
      const w = world({ ...green, views: [{ main: 'main1' }, { main: 'main1', sha: 'a-persons-commit' }] });
      const outcome = await tonight(w);
      assert.deepEqual(merges(w), []);
      assert.equal(outcome.merge.why, 'head-moved');
    });

    for (const row of [
      { situation: 'somebody else opened a pull request from a branch of the same name', view: { own: false }, why: 'not-ours' },
      { situation: 'the pull request came from another account', view: { author: 'somebody' }, why: 'not-ours' },
      { situation: 'the branch is not today’s', view: { branch: 'dependency-fixes/2026-12-16' }, why: 'not-ours' },
      { situation: 'the pull request is the trial draft', view: { branch: TRIAL_BRANCH }, why: 'not-ours' },
      { situation: 'the engineer closed it by hand', view: { open: false }, why: 'closed' },
      { situation: 'the engineer merged it by hand first', view: { open: false, merged: true }, why: 'merged' },
      { situation: 'it was made a draft again', view: { draft: true }, why: 'draft' },
      { situation: 'a conversation on it is unresolved', view: { unresolved: true }, why: 'conversation' },
    ]) {
      it(`${row.situation}: not merged, not reopened, nothing written`, async () => {
        const w = world({ ...green, views: [row.view] });
        const outcome = await tonight(w);
        assert.equal(outcome.merge.why, row.why);
        assert.deepEqual(w.calls, ['open pull #300 with 6 fixed', 'wait sha1: green']);
      });
    }

    it('the 8 rounds are all used: main moving means no round is left, so it is left for tomorrow', async () => {
      // 17 units with one at fault: 2 for the first, 5 on the draft (it cannot check the rest), 1 for the clean pull request.
      const names = Array.from({ length: 17 }, (_, index) => (index === 11 ? 'zod' : `pkg${String(index).padStart(2, '0')}`));
      const calm = world({ names });
      const outcome = await tonight(calm);
      assert.equal(outcome.rounds, MOST_ROUNDS);
      assert.deepEqual(outcome.merge, { merged: true });
      assert.equal(calm.calls.filter((call) => /^merge #200 at sha\d+ by squash$/.test(call)).length, 1);

      const moved = world({ names, views: [{ main: 'main1' }] });
      const late = await tonight(moved);
      assert.equal(late.rounds, MOST_ROUNDS);
      assert.equal(late.merge.why, 'no-round');
      assert.ok(!moved.calls.some((call) => /^(update|merge)/.test(call)));
    });

    it('the clean pull request merges after the search, once', async () => {
      const w = world();
      const outcome = await tonight(w);
      assert.deepEqual(merges(w), ['merge #200 at sha5 by squash']);
      assert.deepEqual(outcome.merge, { merged: true });
    });

    it('the clean pull request could not be made ready: it is a draft, so it is not merged', async () => {
      const w = world({ failReady: true });
      const outcome = await tonight(w);
      assert.deepEqual(merges(w), []);
      assert.equal(outcome.merge, null);
    });

    it('the clean pull request is red: not merged', async () => {
      const w = world({ answer: ({ text, waits }) => (fixedOf(text).has('zod') || waits === 6 ? { answer: 'red' } : { answer: 'green' }) });
      await tonight(w);
      assert.deepEqual(merges(w), []);
    });

    it('a dry run merges nothing', async () => {
      const w = world(green);
      delete w.ports.github;
      const outcome = await tonight(w);
      assert.equal(outcome.merge, null);
    });

    it('a night that waits for CI but has no port to merge with fails before it writes anything, and says which', async () => {
      const w = world(green);
      assert.deepEqual(missingPorts({ ...w.github, mainIsRed: w.ports.mainIsRed }), []);
      delete w.github.merge;
      assert.deepEqual(missingPorts({ ...w.github, mainIsRed: w.ports.mainIsRed }), ['merge']);
      await assert.rejects(tonight(w), /missing ports: merge/);
      assert.deepEqual(w.calls, []);
    });
  });

  describe('a dependency fixes night that could not merge says so, and the issue is true of what merged', () => {
    it('GitHub refuses the merge: the pull request stays open, and the issue says so in a fixed sentence with no error text', async () => {
      const w = world({ ...green, mergeAnswer: Object.assign(new Error('GitHub answered 422 for PUT /x: GHSA-xxxx-yyyy @someone'), { status: 422 }) });
      const outcome = await tonight(w);
      assert.ok(!w.calls.some((call) => call.startsWith('close')));
      assert.equal(outcome.merge.refused, true);
      assert.equal(outcome.issue.kind, 'create');
      assert.match(outcome.issue.body, /GitHub would not merge tonight's pull request, which is green, so it stays open\. Pull request: https:\/\/github\.com\/o\/r\/pull\/300 Merge it by hand/);
      assert.doesNotMatch(outcome.issue.body, /GHSA|@someone|422|severity|critical/);
    });

    it('a required check beside CI did not pass: not merged, the pull request stays, and the issue says which until a night merges', async () => {
      const failing = { ...green, checks: () => ({ passed: false, name: 'Engineer approval', detail: 'not finished' }) };
      const w = world(failing);
      const outcome = await tonight(w);
      assert.ok(!w.calls.some((call) => /^(merge|close)/.test(call)));
      assert.equal(outcome.merge.why, 'Engineer approval not finished');
      assert.match(outcome.issue.body, /`Engineer approval` did not pass on tonight's pull request, so it was not merged and stays open\. Pull request: https:\/\/github\.com\/o\/r\/pull\/300 /);
      const issue = { number: 8, state: 'open', body: outcome.issue.body };
      assert.equal((await tonight(world({ ...failing, issue }))).issue.kind, 'none');
      assert.equal((await tonight(world({ ...green, issue }))).issue.kind, 'close');
    });

    it('the checks are read again on the commit that brought main in, and one that fails there stops the merge', async () => {
      const w = world({ ...green, views: [{ main: 'main1' }], checks: (sha) => (sha === 'sha2' ? { passed: false, name: 'Reviews', detail: 'failed' } : { passed: true }) });
      const outcome = await tonight(w);
      assert.deepEqual(w.state.checked, ['sha1', 'sha2']);
      assert.equal(outcome.merge.why, 'Reviews failed');
      assert.ok(!w.calls.some((call) => call.startsWith('merge')));
    });

    it('somebody pushed, which stops the checks of the older commit: that is a push, and the issue is not written', async () => {
      const w = world({ ...green, views: [{ sha: 'theirs' }], checks: () => ({ passed: false, name: 'Reviews', detail: 'failed' }) });
      const outcome = await tonight(w);
      assert.equal(outcome.merge.why, 'head-moved');
      assert.equal(outcome.issue.kind, 'none');
    });

    for (const row of [
      { situation: 'GitHub answered with a server error', status: 502 },
      { situation: 'GitHub did not answer at all', status: undefined },
    ]) {
      it(`the merge call got no real answer (${row.situation}): the pull request stays, and the issue is not told GitHub refused`, async () => {
        const w = world({ ...green, mergeAnswer: Object.assign(new Error('fetch failed'), { status: row.status }) });
        const outcome = await tonight(w);
        assert.equal(outcome.merge.why, 'no-answer');
        assert.equal(outcome.merge.refused, undefined);
        assert.equal(outcome.issue.kind, 'none');
      });
    }

    it('the same refusal the next night leaves the issue as it is', async () => {
      const first = await tonight(world({ ...green, mergeAnswer: { merged: false, status: 405 } }));
      const again = world({ ...green, mergeAnswer: { merged: false, status: 405 }, issue: { number: 8, state: 'open', body: first.issue.body } });
      const outcome = await tonight(again);
      assert.equal(outcome.issue.kind, 'none');
      assert.ok(!again.calls.some((call) => call.startsWith('issue')));
    });

    it('a refusal does not come back when the next night merges: the issue closes', async () => {
      const first = await tonight(world({ ...green, mergeAnswer: { merged: false, status: 405 } }));
      const next = world({ ...green, issue: { number: 8, state: 'open', body: first.issue.body } });
      const outcome = await tonight(next);
      assert.equal(outcome.issue.kind, 'close');
    });

    it('somebody pushed in the last moment, which GitHub answers with 409: that is not a refusal, and the issue is not written', async () => {
      const w = world({ ...green, mergeAnswer: { merged: false, status: 409 } });
      const outcome = await tonight(w);
      assert.equal(outcome.merge.why, 'head-moved');
      assert.ok(!w.calls.some((call) => call.startsWith('issue')));
    });

    it('main moved in the last moment, which GitHub answers with 405 "base branch was modified": that is main moving, not a refusal, and the issue is not written', async () => {
      const w = world({ ...green, views: [{}, { main: 'main1' }], mergeAnswer: { merged: false, status: 405 } });
      const outcome = await tonight(w);
      assert.equal(outcome.merge.why, 'main-moved');
      assert.equal(outcome.merge.refused, undefined);
      assert.ok(!w.calls.some((call) => call.startsWith('issue')));
    });

    it('the engineer merged it by hand between the look and the merge: GitHub refuses, the pull request is found merged, and nothing is written', async () => {
      const w = world({ ...green, views: [{}, { open: false, merged: true }], mergeAnswer: { merged: false, status: 405 } });
      const outcome = await tonight(w);
      assert.equal(outcome.merge.why, 'merged');
      assert.ok(!w.calls.some((call) => call.startsWith('issue')));
    });

    it('the merge went through but its answer was lost: the pull request is found merged, and it is not said to be refused', async () => {
      const w = world({ ...green, views: [{}, { open: false, merged: true }], mergeAnswer: new Error('fetch failed') });
      const outcome = await tonight(w);
      assert.equal(outcome.merge.refused, undefined);
      assert.ok(!w.calls.some((call) => call.startsWith('issue')));
    });

    it('what merged is not listed as stuck: the package that failed before and passes now goes in, and the list is empty', async () => {
      const body = `<!-- dependency-fixes -->\nintro\n\n<!-- list -->\n- \`zod\` 1: CI failed with 1.0.1 on 2026-12-17. Run: ${runLink(REPO, 77)}\n<!-- /list -->\n`;
      const w = world({ ...green, issue: { number: 5, state: 'open', body }, views: [{ branch: 'dependency-fixes/2026-12-24' }] });
      const outcome = await runNight({ ports: w.ports, date: '2026-12-24', repo: REPO });
      assert.deepEqual(outcome.merge, { merged: true });
      assert.deepEqual(outcome.stuck, []);
      assert.equal(outcome.issue.kind, 'close');
      assert.deepEqual(w.calls.filter((call) => /^(merge|issue)/.test(call)), ['merge #300 at sha1 by squash', 'issue close']);
    });

    it('the issue is written after the merge, never before', async () => {
      const w = world({ names: ['alpha', 'zod'], answer: ({ text }) => (fixedOf(text).has('zod') ? { answer: 'red' } : { answer: 'green' }) });
      await tonight(w);
      const merged = w.calls.findIndex((call) => call.startsWith('merge'));
      assert.ok(merged > -1 && merged < w.calls.findIndex((call) => call.startsWith('issue')));
    });
  });
});
