//
// Unit test over apps/api/wrangler.jsonc: production answers on
// cockpit.conselit.be as well as on its workers.dev address, while staging and
// the local stack take no domain ("Production address, step 1", issue 2348).
// Attaching a domain exists only on Cloudflare's network, so what a test can
// hold is the configuration that asks for it. Wrangler inherits `routes` and
// `workers_dev`, so staging and local must state their own.
//

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { withoutComments } from './teams-package.mjs';

const wrangler = JSON.parse(withoutComments(readFileSync(new URL('../../apps/api/wrangler.jsonc', import.meta.url), 'utf8')));

describe('Production address', () => {
  describe('production answers on cockpit.conselit.be as well as on its workers.dev address, with its origin unchanged', () => {
    it('attaches exactly one domain, cockpit.conselit.be, as a custom domain', () => {
      assert.deepEqual(wrangler.routes, [{ pattern: 'cockpit.conselit.be', custom_domain: true }]);
    });

    it('keeps answering on its workers.dev address', () => {
      assert.equal(wrangler.workers_dev, true);
    });

    it('keeps its origin on the workers.dev address', () => {
      assert.equal(wrangler.vars.APP_ORIGIN, 'https://cockpit.vanhoutte-michael.workers.dev');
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
  });
});
