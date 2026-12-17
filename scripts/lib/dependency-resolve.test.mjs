//
// Unit test over scripts/lib/dependency-resolve.mjs: what the nightly dependency
// fixes write into a checkout before resolving, and what they leave behind when
// the resolver throws ("Open one pull request a night with every fix that can be
// applied, and list the rest", issue 2420). The resolver is a recording stand-in
// and the checkout a temporary directory.
//

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { resolveIn } from './dependency-resolve.mjs';

const SETTINGS = 'packages:\n  - apps/*\n';
const PACKAGE = '{\n  "dependencies": {\n    "hono": "4.1.0"\n  }\n}\n';
const PLAN = { forced: [{ name: 'hono', line: '4', version: '4.2.0', exempt: false }], edits: [{ importer: '.', name: 'hono', from: '4.1.0', to: '4.2.0' }], exempt: [] };

describe('Harness Monitor', () => {
  describe('the dependency fixes resolve in a checkout and leave it as they found it where that fails', () => {
    let dir;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'dependency-resolve-'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'pnpm-workspace.yaml'), SETTINGS);
      writeFileSync(join(dir, 'package.json'), PACKAGE);
      writeFileSync(join(dir, 'pnpm-lock.yaml'), 'before\n');
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('forces the versions for the first resolve, takes the force away for the second but keeps the 3-day wait, and returns the lockfile', () => {
      const seen = [];
      const result = resolveIn(dir, { ...PLAN, exempt: ['hono@4.2.0'] }, {
        minimumReleaseAgeMinutes: 4320,
        run: () => {
          seen.push(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8'));
          writeFileSync(join(dir, 'pnpm-lock.yaml'), `resolved ${seen.length}\n`);
        },
      });
      assert.match(seen[0], /overrides:\n {2}'hono@4': '4.2.0'/);
      assert.match(seen[0], /minimumReleaseAge: 4320/);
      assert.doesNotMatch(seen[1], /overrides/);
      assert.match(seen[1], /minimumReleaseAge: 4320\nminimumReleaseAgeExclude:\n {2}- 'hono@4\.2\.0'/);
      assert.equal(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8'), SETTINGS);
      assert.equal(result.lockfile, 'resolved 2\n');
      assert.deepEqual(result.files.map((file) => file.path), ['package.json']);
      assert.match(result.files[0].text, /"hono": "4.2.0"/);
    });

    it('leaves the checkout as it found it where it works, so the next set is resolved from the original lockfile and settings', () => {
      const run = () => writeFileSync(join(dir, 'pnpm-lock.yaml'), 'resolved\n');
      const options = { minimumReleaseAgeMinutes: 4320, run };
      const first = resolveIn(dir, PLAN, options);
      assert.equal(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8'), 'before\n');
      assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), PACKAGE);
      assert.equal(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8'), SETTINGS);
      // A second set sees the original lockfile, not the first set's, and keeps the 3-day wait in both of its resolves.
      const seen = [];
      resolveIn(dir, { forced: [], edits: [], exempt: [] }, { minimumReleaseAgeMinutes: 4320, run: () => { seen.push([readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8'), readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')]); } });
      assert.deepEqual(seen.map(([lock]) => lock), ['before\n', 'before\n']);
      assert.ok(seen.every(([, settings]) => /minimumReleaseAge: 4320/.test(settings)));
      assert.equal(first.lockfile, 'resolved\n');
    });

    for (const failing of [1, 2]) {
      it(`restores the settings, the edited package files and the lockfile where resolve ${failing} throws`, () => {
        let calls = 0;
        assert.throws(
          () => resolveIn(dir, PLAN, { minimumReleaseAgeMinutes: 4320, run: () => { calls += 1; writeFileSync(join(dir, 'pnpm-lock.yaml'), 'half\n'); if (calls === failing) throw new Error('pnpm could not resolve'); } }),
          /could not resolve/,
        );
        assert.equal(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8'), SETTINGS);
        assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), PACKAGE);
        assert.equal(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8'), 'before\n');
      });
    }

    it('writes nothing where a range is not written as expected', () => {
      assert.throws(() => resolveIn(dir, { ...PLAN, edits: [{ importer: '.', name: 'hono', from: '^9.0.0', to: '^9.1.0' }] }, { minimumReleaseAgeMinutes: 4320, run: () => assert.fail('no resolve') }), /not written as/);
      assert.equal(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8'), SETTINGS);
    });
  });
});
