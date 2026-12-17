//
// Unit test over scripts/lib/dependency-night.mjs: the order of one night of the
// dependency fixes, with every outside call handed in and recorded ("Open one
// pull request a night with every fix that can be applied, and list the rest",
// issue 2420). The rows are what reaches GitHub, and when.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { reportFailure, runNight } from './dependency-night.mjs';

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
