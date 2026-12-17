//
// Unit test over scripts/lib/dependency-night.mjs: the order of one night of the
// dependency fixes, with every outside call handed in and recorded ("Open one
// pull request a night with every fix that can be applied, and list the rest",
// issue 2420). The rows are what reaches GitHub, and when.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { reportFailure, runNight } from './dependency-night.mjs';
import { NightError, readMemory, runLink } from './dependency-issue.mjs';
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
function world({ names = ['alpha', 'beta', 'gamma', 'delta', 'zod', 'epsilon'], faulty = (fixed) => fixed.has('zod'), open = [], issue = null, main = { red: false }, answer, failTrial = false, failReady = false, readyError, resolves } = {}) {
  const calls = [];
  const published = new Map();
  const state = { next: 0, waits: 0, resolves: [], marked: [] };
  const alerts = names.map((name, index) => ({ number: index + 1, package: name, range: '< 1.0.1', fixed: '1.0.1', severity: 'high' }));
  const github = {
    openPulls: async () => open,
    closePull: async (number) => calls.push(`close ${number}`),
    publish: async ({ kind, files, draft, existing }) => {
      state.next += 1;
      const sha = `sha${state.next}`;
      const text = files.find((file) => file.path === 'pnpm-lock.yaml').text;
      published.set(sha, text);
      const number = kind === 'trial' ? (existing ?? 100) : kind === 'clean' ? 200 : 300;
      calls.push(`${existing ? 'push to' : 'open'} ${kind}${draft ? ' draft' : ''} #${number} with ${fixedOf(text).size} fixed`);
      return { url: `https://github.com/${REPO}/pull/${number}`, number, sha };
    },
    markReady: async (number) => {
      if (failReady) throw readyError ?? new Error('GitHub would not mark the pull request ready');
      state.marked.push(number);
      calls.push(`ready ${number}`);
    },
    findIssue: async () => issue,
    writeIssue: async (action) => calls.push(`issue ${action.kind}`),
    ci: {
      wait: async ({ sha, after = 0 }) => {
        state.waits += 1;
        if (failTrial && published.get(sha) && fixedOf(published.get(sha)).size < names.length && state.waits > 2) throw new Error('GitHub answered 502');
        const custom = answer?.({ sha, text: published.get(sha), waits: state.waits });
        const result = custom ?? { answer: faulty(fixedOf(published.get(sha))) ? 'red' : 'green' };
        calls.push(`wait ${sha}: ${result.answer}`);
        return { detail: '', runId: 5000 + state.waits, attempt: after + 1, ...result };
      },
      rerun: async ({ sha }) => calls.push(`rerun ${sha}`),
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
      assert.deepEqual(w.calls, ['open pull #300 with 6 fixed', 'wait sha1: red', 'rerun sha1', 'wait sha1: green']);
      assert.deepEqual(outcome.stuck, []);
      assert.equal(outcome.rounds, 2);
      assert.equal(outcome.pull.number, 300);
    });

    it('green the first time: one round, and the pull request stays for the engineer', async () => {
      const w = world({ faulty: () => false });
      const outcome = await tonight(w);
      assert.equal(outcome.rounds, 1);
      assert.deepEqual(w.calls, ['open pull #300 with 6 fixed', 'wait sha1: green']);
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