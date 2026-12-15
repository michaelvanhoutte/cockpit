//
// Unit tests over apps/api/wrangler.jsonc and the tracked files: production
// answers only on cockpit.conselit.be, and nothing outside staging names its
// old workers.dev address ("Production address, step 2", issue 2349). Attaching
// a domain exists only on Cloudflare's network, so what a test can hold is the
// configuration that asks for it. Wrangler inherits `routes` and
// `workers_dev`, so staging and local must state their own.
//
// The old address is built from parts so that this file does not name it.
//

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { withoutComments } from './teams-package.mjs';

const wrangler = JSON.parse(withoutComments(readFileSync(new URL('../../apps/api/wrangler.jsonc', import.meta.url), 'utf8')));

const ROOT = new URL('../../', import.meta.url);
const SUBDOMAIN = ['vanhoutte', 'michael'].join('-');
const OLD_PRODUCTION = ['cockpit', SUBDOMAIN, 'workers', 'dev'].join('.');
const STAGING = ['cockpit-staging', SUBDOMAIN, 'workers', 'dev'].join('.');
// The old host anywhere, percent-encoded inside a URL included, and production's workers.dev
// address built from a template: `cockpit.`, a `${...}` or `${{ ... }}` placeholder, then
// `.workers.dev`. Staging's host never contains either, so it needs no exclusion. The examples
// below are built from parts, so this file does not match its own rule.
const OLD_PRODUCTION_RULE = new RegExp(
  `${OLD_PRODUCTION.replaceAll('.', '\\.')}|(?<![\\w-])cockpit\\.\\$\\{\\{?[^}]*\\}\\}?\\s*\\.workers\\.dev`,
  'i',
);

describe('Production address', () => {
  describe('production answers only on cockpit.conselit.be', () => {
    it('takes cockpit.conselit.be as its origin', () => {
      assert.equal(wrangler.vars.APP_ORIGIN, 'https://cockpit.conselit.be');
    });

    it('has its workers.dev address off', () => {
      assert.equal(wrangler.workers_dev, false);
    });

    it('attaches exactly one domain, cockpit.conselit.be, as a custom domain', () => {
      assert.deepEqual(wrangler.routes, [{ pattern: 'cockpit.conselit.be', custom_domain: true }]);
    });
  });

  describe('staging and the local stack keep their own addresses and take no domain', () => {
    it('gives staging no routes, stated in its own block', () => {
      assert.deepEqual(wrangler.env.staging.routes, []);
    });

    it('keeps staging on its workers.dev address, stated in its own block', () => {
      assert.equal(wrangler.env.staging.workers_dev, true);
    });

    it('gives the local stack no routes, stated in its own block', () => {
      assert.deepEqual(wrangler.env.local.routes, []);
    });

    it('gives every other environment no routes, stated in its own block, so none takes the domain from production', () => {
      for (const [name, block] of Object.entries(wrangler.env)) {
        assert.deepEqual(block.routes, [], `env.${name} states routes: []`);
      }
    });

    it('sends staging usage records to production at its custom domain', () => {
      assert.equal(wrangler.env.staging.vars.USAGE_RECORDING_URL, 'https://cockpit.conselit.be');
    });
  });

  describe('nothing outside staging names production\'s old address', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\0')
      .filter((file) => file && !file.startsWith('poc/'));

    it('is named by no tracked file outside poc/', () => {
      const named = tracked.filter((file) => {
        try {
          return OLD_PRODUCTION_RULE.test(readFileSync(new URL(file, ROOT), 'utf8'));
        } catch {
          return false; // deleted in the working tree, or not a regular file
        }
      });
      assert.deepEqual(named, []);
    });

    it('does not match staging\'s own address, which stays', () => {
      assert.equal(OLD_PRODUCTION_RULE.test(`https://${STAGING}`), false);
      assert.equal(OLD_PRODUCTION_RULE.test(`https://${OLD_PRODUCTION}`), true);
      assert.equal(OLD_PRODUCTION_RULE.test(`resource=https%3A%2F%2F${OLD_PRODUCTION}%2Fapps`), true);
      const placeholder = ['$', '{{ vars.CLOUDFLARE_WORKERS_SUBDOMAIN }}'].join('');
      assert.equal(OLD_PRODUCTION_RULE.test(`https://${['cockpit', placeholder, 'workers', 'dev'].join('.')}`), true);
      assert.equal(OLD_PRODUCTION_RULE.test(`https://cockpit-staging.${placeholder}.workers.dev`), false);
      assert.ok(
        tracked.some((file) => {
          try {
            return readFileSync(new URL(file, ROOT), 'utf8').includes(STAGING);
          } catch {
            return false;
          }
        }),
        'staging address still present in the repository',
      );
    });
  });
});
