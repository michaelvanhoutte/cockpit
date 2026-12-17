//
// Unit test over scripts/lib/dependency-alerts.mjs: the alerts the nightly
// dependency fixes act on ("Open one pull request a night with every fix that
// can be applied, and list the rest", issue 2420). The API's rows and pages are
// handed in.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { appAlerts, nextPage, readAlerts } from './dependency-alerts.mjs';

const row = (number, manifest = 'pnpm-lock.yaml', over = {}) => ({
  number,
  state: 'open',
  dependency: { manifest_path: manifest, package: { name: 'hono' } },
  security_vulnerability: { package: { name: 'hono' }, vulnerable_version_range: '< 4.2.0', first_patched_version: { identifier: '4.2.0' }, severity: 'medium' },
  ...over,
});

/** A fetch answering with the given pages, each with the `Link` header that points at the next. */
function pagesOf(...pages) {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    const index = asked.length - 1;
    return { ok: true, status: 200, json: async () => pages[index], headers: { get: () => (index < pages.length - 1 ? `<https://api.github.com/page${index + 2}>; rel="next"` : null) } };
  };
  return { fetchImpl, asked };
}

describe('Harness Monitor', () => {
  describe('the dependency fixes read the alerts of the app, and all of them', () => {
    it('ignores an alert on a lockfile under poc/', () => {
      const alerts = appAlerts([row(1), row(2, 'poc/rich-text-spike/pnpm-lock.yaml')]);
      assert.deepEqual(alerts.map((alert) => alert.number), [1]);
    });

    it('takes the first fixed version, and none where there is no fix yet', () => {
      const [fixed, unfixed] = appAlerts([row(1), row(2, 'pnpm-lock.yaml', { security_vulnerability: { package: { name: 'qs' }, vulnerable_version_range: '<= 6.16.0', first_patched_version: null, severity: 'high' } })]);
      assert.equal(fixed.fixed, '4.2.0');
      assert.equal(unfixed.fixed, null);
      assert.equal(unfixed.package, 'qs');
    });

    it('reads every page when the alerts span more than one', async () => {
      const { fetchImpl, asked } = pagesOf([row(1), row(2)], [row(3)]);
      const alerts = await readAlerts({ repo: 'o/r', token: 't', fetchImpl });
      assert.deepEqual(alerts.map((alert) => alert.number), [1, 2, 3]);
      assert.equal(asked.length, 2);
      assert.equal(asked[1], 'https://api.github.com/page2');
    });

    it('stops with an error, rather than working from some of them, when a page cannot be read', async () => {
      let calls = 0;
      const fetchImpl = async () => {
        calls += 1;
        if (calls === 2) return { ok: false, status: 502, headers: { get: () => null } };
        return { ok: true, status: 200, json: async () => [row(1)], headers: { get: () => '<https://api.github.com/page2>; rel="next"' } };
      };
      await assert.rejects(readAlerts({ repo: 'o/r', token: 't', fetchImpl }), /alerts could not be read: GitHub answered 502/);
    });

    it('finds the next page in a Link header', () => {
      assert.equal(nextPage('<https://a/1>; rel="prev", <https://a/3>; rel="next"'), 'https://a/3');
      assert.equal(nextPage('<https://a/1>; rel="prev"'), null);
    });
  });
});
