//
// Unit test over scripts/lib/dependency-log.mjs: what the nightly dependency
// fixes print and hand to git ("Open one pull request a night with every fix
// that can be applied, and list the rest", issue 2420). On GitHub Actions the
// log of this public repository is public, so it must say nothing of severity,
// how many alerts are open or what waits, and hold no token.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { logText, onActions, pushEnvironment, redact, renderOutcome, secretsOf, withoutSecrets } from './dependency-log.mjs';
import { runNight } from './dependency-night.mjs';

const OUTCOME = {
  alerts: 90,
  forced: [{ name: 'hono', line: '4', version: '4.13.16', exempt: true }],
  moves: [{ name: 'hono', line: '4', from: ['4.13.1'], to: ['4.13.16'] }],
  stuck: [{ package: 'glob', line: '11', reason: { kind: 'major' }, partly: false }],
  closed: [],
  pull: null,
  issue: { kind: 'none' },
};

describe('Harness Monitor', () => {
  describe('the dependency fixes print nothing a public log should not hold', () => {
    it('on Actions it leaves out the alert count and which fix is critical, also in a dry run', () => {
      const text = renderOutcome(OUTCOME, { dryRun: true, quiet: true });
      assert.doesNotMatch(text, /critical|90|open alerts|no wait|waiting/i);
      assert.match(text, /hono@4 -> 4\.13\.16/);
    });

    it('on a local run it keeps them', () => {
      const text = renderOutcome(OUTCOME, { dryRun: true, quiet: false });
      assert.match(text, /90 open alerts/);
      assert.match(text, /critical, no wait/);
    });

    it('the night logs no count of alerts or of waiting lines on Actions', async () => {
      const lines = [];
      const lock = "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      hono:\n        specifier: ^4.0.0\n        version: 4.1.0\n\npackages:\n\n  hono@4.1.0:\n    resolution: {integrity: sha512-x}\n\nsnapshots:\n\n  hono@4.1.0: {}\n";
      const ports = {
        readAlerts: async () => [{ number: 1, package: 'hono', range: '< 4.2.0', fixed: '4.2.0', severity: 'critical' }],
        readWorkspace: async () => ({ lockfile: lock, workspace: '' }),
        registry: async () => ({ versions: { '4.2.0': {} }, time: { '4.2.0': '2026-01-01T00:00:00Z' } }),
        resolve: async () => ({ lockfile: lock.replaceAll('4.1.0', '4.2.0'), files: [] }),
        now: () => Date.parse('2026-12-17T00:00:00Z'),
      };
      await runNight({ ports, date: '2026-12-17', log: (line) => lines.push(line), quiet: true });
      assert.deepEqual(lines, []);
      await runNight({ ports, date: '2026-12-17', log: (line) => lines.push(line) });
      assert.match(lines.join('\n'), /1 open alerts/);
    });

    it('knows it runs on Actions from the environment', () => {
      assert.equal(onActions({ GITHUB_ACTIONS: 'true' }), true);
      assert.equal(onActions({}), false);
    });
  });

  describe('the dependency fixes keep the App’s token out of their log', () => {
    it('takes a secret out of an error text wherever it appears', () => {
      assert.equal(redact('failed for https://x-access-token:ghs_abcd1234@github.com/o/r and ghs_abcd1234', ['ghs_abcd1234']), 'failed for https://x-access-token:***@github.com/o/r and ***');
    });

    it('takes the token out in the form git is handed it too', () => {
      const [raw, header] = secretsOf('ghs_abcd1234');
      assert.equal(redact(`AUTHORIZATION: basic ${header} and ${raw}`, secretsOf('ghs_abcd1234')), 'AUTHORIZATION: basic *** and ***');
      assert.deepEqual(secretsOf(undefined), []);
    });

    it('on Actions a failed resolve is said by its step only, and any other error with the token taken out', () => {
      const resolving = Object.assign(new Error('pnpm could not resolve the set: no matching version for hono@4.13.16 (minimumReleaseAge)'), { step: 'resolve' });
      assert.doesNotMatch(logText(resolving, { quiet: true }), /hono|4\.13|minimumReleaseAge/);
      assert.match(logText(resolving, { quiet: false }), /hono@4\.13\.16/);
      assert.equal(logText(new Error('failed with ghs_abcd1234'), { quiet: true, secrets: ['ghs_abcd1234'] }), 'failed with ***');
    });

    it('adds its git config after any the environment already holds', () => {
      const env = pushEnvironment({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a', GIT_CONFIG_VALUE_0: 'b', GIT_CONFIG_KEY_1: 'c', GIT_CONFIG_VALUE_1: 'd' }, 'ghs_abcd1234');
      assert.equal(env.GIT_CONFIG_COUNT, '3');
      assert.equal(env.GIT_CONFIG_KEY_2, 'http.https://github.com/.extraheader');
      assert.equal(env.GIT_CONFIG_KEY_0, 'a');
    });

    it('hands the token to git as a header, never in the address of the remote', () => {
      const env = pushEnvironment({ PATH: '/bin' }, 'ghs_abcd1234');
      assert.equal(env.PATH, '/bin');
      assert.equal(env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
      assert.equal(Buffer.from(env.GIT_CONFIG_VALUE_0.replace('AUTHORIZATION: basic ', ''), 'base64').toString(), 'x-access-token:ghs_abcd1234');
      assert.ok(!Object.entries(env).some(([key, value]) => key !== 'GIT_CONFIG_VALUE_0' && String(value).includes('ghs_abcd1234')));
    });
  });

  describe('the dependency fixes keep their tokens from every child process', () => {
    it('removes every token and key, in any letter case, and leaves the rest as it was', () => {
      const env = { PATH: '/bin', Path: 'C:\\bin', HOME: '/h', NPM_CONFIG_STORE_DIR: '/s', CI: 'true', APP_ID: '1', APP_TOKEN: 'a', APP_KEY: 'b', GITHUB_TOKEN: 'c', GH_TOKEN: 'd', github_token: 'e', ACTIONS_RUNTIME_TOKEN: 'f', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'g', ACTIONS_ID_TOKEN_REQUEST_URL: 'u', ACTIONS_CACHE_URL: 'https://cache' };
      assert.deepEqual(withoutSecrets(env), { PATH: '/bin', Path: 'C:\\bin', HOME: '/h', NPM_CONFIG_STORE_DIR: '/s', CI: 'true', APP_ID: '1', ACTIONS_CACHE_URL: 'https://cache' });
    });
  });});
