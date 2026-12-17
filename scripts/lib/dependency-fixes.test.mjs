//
// Unit test over scripts/lib/dependency-fixes.mjs: which versions the nightly
// dependency fixes take and what they leave out ("Open one pull request a night
// with every fix that can be applied, and list the rest", issue 2420). Alerts,
// lockfile, release dates and the registry's answers are handed in as plain
// objects; each row is a decision on them.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { appliedMoves, decideFixes, stuckAfter } from './dependency-fixes.mjs';
import { parseLockfile } from './dependency-lockfile.mjs';
import { compareVersions, lineOf } from './semver.mjs';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-17T04:17:00Z');
const OLD = new Date(NOW - 30 * DAY).toISOString();
const ago = (ms) => new Date(NOW - ms).toISOString();

/**
 * A lockfile as pnpm writes it, from plain lists: `installed` as `[name, version, peers?]`,
 * `edges` as `[parent, parentVersion, child, childVersion]`, `direct` as `[name, version, specifier]`.
 */
function lockfileOf({ installed = [], edges = [], direct = [] }) {
  const lines = ["lockfileVersion: '9.0'", '', 'importers:', '', '  .:', '    dependencies:'];
  for (const [name, version, specifier] of direct) lines.push(`      '${name}':`, `        specifier: ${specifier}`, `        version: ${version}`);
  lines.push('', 'packages:', '');
  for (const [name, version, peers] of installed) {
    lines.push(`  '${name}@${version}':`, '    resolution: {integrity: sha512-x}');
    if (peers) lines.push('    peerDependencies:', ...Object.entries(peers).map(([peer, range]) => `      ${peer}: ${range}`));
    lines.push('');
  }
  lines.push('snapshots:', '');
  for (const [name, version] of installed) {
    const own = edges.filter(([parent, parentVersion]) => parent === name && parentVersion === version);
    lines.push(`  '${name}@${version}':${own.length ? '' : ' {}'}`);
    if (own.length) lines.push('    dependencies:', ...own.map(([, , child, childVersion]) => `      '${child}': ${childVersion}`));
    lines.push('');
  }
  return lines.join('\n');
}

/** What the registry says: `{ name: { version: { released, deps?, peers? } } }`, the release as a date or ISO text. */
function registryOf(packages) {
  return async (name) => {
    const versions = {};
    const time = {};
    for (const [version, entry] of Object.entries(packages[name] ?? {})) {
      versions[version] = { dependencies: entry.deps, peerDependencies: entry.peers };
      time[version] = entry.released ?? OLD;
    }
    return { versions, time };
  };
}

let counter = 0;
const alert = (name, range, fixed, severity = 'medium') => ({ number: (counter += 1), package: name, range, fixed, severity });

/** The installed list after a resolve that held every forced version: each copy on a forced line is that version. */
function held(installed, forced) {
  const seen = new Set();
  return installed
    .map(([name, version, peers]) => {
      const entry = forced.find((each) => each.name === name && each.line === lineOf(version) && compareVersions(each.version, version) > 0);
      return [name, entry ? entry.version : version, peers];
    })
    .filter(([name, version]) => !seen.has(`${name}@${version}`) && seen.add(`${name}@${version}`));
}

/**
 * Decides over a world and returns the plan and the verdict on the lockfile as it stands after the plan's versions are in
 * (`after: 'unchanged'` where the resolve held none of them, or a lockfile of its own).
 */
async function plan({ alerts, installed, edges, direct, registry, patched = [], after, held: hold }) {
  const before = parseLockfile(lockfileOf({ installed, edges, direct }));
  const decided = await decideFixes({ alerts, lockfile: before, registry: registryOf(registry), patched, now: NOW, held: hold });
  const next = after === 'unchanged' ? { installed, edges, direct } : (after ?? { installed: held(installed, decided.forced), edges, direct });
  const resolved = parseLockfile(lockfileOf({ edges, direct, ...next }));
  return { decided, before, resolved, stuck: stuckAfter({ alerts, before, after: resolved, decided }), forced: decided.forced.map((entry) => `${entry.name}@${entry.line} ${entry.version}`) };
}

describe('Harness Monitor', () => {
  describe('the nightly dependency fixes take the lowest version that clears a package’s alerts, and only where that is a small step', () => {
    const rows = [
      {
        situation: 'three alerts on one package, fixed in three versions: the highest of the three',
        alerts: [alert('hono', '< 4.2.0', '4.2.0'), alert('hono', '< 4.5.0', '4.5.0'), alert('hono', '< 4.3.0', '4.3.0')],
        installed: [['hono', '4.1.0']],
        registry: { hono: { '4.2.0': {}, '4.3.0': {}, '4.5.0': {}, '4.9.0': {} } },
        forced: ['hono@4 4.5.0'],
        stuck: [],
      },
      {
        situation: 'newer versions exist beyond the fix: not taken',
        alerts: [alert('hono', '< 4.2.0', '4.2.0')],
        installed: [['hono', '4.1.0']],
        registry: { hono: { '4.2.0': {}, '4.3.0': {}, '5.0.0': {} } },
        forced: ['hono@4 4.2.0'],
        stuck: [],
      },
      {
        situation: 'the fix has another first number: left out, only a new major version',
        alerts: [alert('glob', '<= 10.4.0', '11.0.0')],
        installed: [['glob', '10.4.0']],
        registry: { glob: { '11.0.0': {} } },
        forced: [],
        stuck: ['glob 10: major'],
      },
      {
        situation: 'a 0.x package whose fix has another second number: left out, the same reason',
        alerts: [alert('esbuild', '<= 0.24.2', '0.25.0')],
        installed: [['esbuild', '0.24.2']],
        registry: { esbuild: { '0.25.0': {}, '0.24.3': {} } },
        forced: [],
        stuck: ['esbuild 0.24: major'],
      },
      {
        situation: 'a 0.x package whose fix keeps the second number goes in',
        alerts: [alert('esbuild', '< 0.24.3', '0.24.3')],
        installed: [['esbuild', '0.24.2']],
        registry: { esbuild: { '0.24.3': {} } },
        forced: ['esbuild@0.24 0.24.3'],
        stuck: [],
      },
      {
        situation: 'two major lines installed, both with an alert: each gets its own fix',
        alerts: [alert('brace-expansion', '>= 2.0.0, < 2.1.7', '2.1.7'), alert('brace-expansion', '>= 4.0.0, < 5.0.12', '5.0.12')],
        installed: [['brace-expansion', '2.1.4'], ['brace-expansion', '5.0.9']],
        registry: { 'brace-expansion': { '2.1.7': {}, '5.0.12': {} } },
        forced: ['brace-expansion@2 2.1.7', 'brace-expansion@5 5.0.12'],
        stuck: [],
      },
      {
        situation: 'one line has a small-step fix and the other none: the first goes in, the second is listed',
        alerts: [alert('glob', '< 10.5.0', '10.5.0'), alert('glob', '>= 11.0.0, <= 11.2.0', '12.0.0')],
        installed: [['glob', '10.4.0'], ['glob', '11.1.0']],
        registry: { glob: { '10.5.0': {}, '12.0.0': {} } },
        forced: ['glob@10 10.5.0'],
        stuck: ['glob 11: major'],
      },
      {
        situation: 'the alert has no fixed version yet: left out and listed',
        alerts: [alert('qs', '>= 6.7.0, <= 6.16.0', null)],
        installed: [['qs', '6.16.0']],
        registry: { qs: { '6.16.0': {} } },
        forced: [],
        stuck: ['qs 6: no-fix'],
      },
    ];
    for (const row of rows) {
      it(row.situation, async () => {
        const result = await plan(row);
        assert.deepEqual(result.forced, row.forced);
        assert.deepEqual(result.stuck.map((line) => `${line.package} ${line.line}: ${line.reason.kind}`), row.stuck);
      });
    }
  });

  describe('a version waits until it is 3 days old, unless it fixes a critical alert', () => {
    const young = (age) => ({ released: ago(age) });
    it('released exactly 3 days ago goes in', async () => {
      const result = await plan({ alerts: [alert('hono', '< 4.2.0', '4.2.0')], installed: [['hono', '4.1.0']], registry: { hono: { '4.2.0': young(3 * DAY) } } });
      assert.deepEqual(result.forced, ['hono@4 4.2.0']);
    });

    it('a minute less waits, the other packages still go in, and it is not listed as stuck', async () => {
      const result = await plan({
        alerts: [alert('hono', '< 4.2.0', '4.2.0'), alert('qs', '< 6.2.0', '6.2.0')],
        installed: [['hono', '4.1.0'], ['qs', '6.1.0']],
        registry: { hono: { '4.2.0': young(3 * DAY - 60_000) }, qs: { '6.2.0': {} } },
      });
      assert.deepEqual(result.forced, ['qs@6 6.2.0']);
      assert.deepEqual(result.stuck, []);
    });

    it('a day old with a critical alert goes in', async () => {
      const result = await plan({ alerts: [alert('cross-spawn', '< 7.1.0', '7.1.0', 'critical')], installed: [['cross-spawn', '7.0.6']], registry: { 'cross-spawn': { '7.1.0': young(DAY) } } });
      assert.deepEqual(result.forced, ['cross-spawn@7 7.1.0']);
    });

    it('the highest fix that is old enough goes in and the newer one waits, unlisted', async () => {
      const result = await plan({
        alerts: [alert('hono', '< 4.2.0', '4.2.0'), alert('hono', '< 4.3.0', '4.3.0')],
        installed: [['hono', '4.1.0']],
        registry: { hono: { '4.2.0': {}, '4.3.0': young(DAY) } },
      });
      assert.deepEqual(result.forced, ['hono@4 4.2.0']);
      assert.deepEqual(result.stuck, []);
    });

    it('a day old and critical, its companion just as new: the companion goes in too', async () => {
      const result = await plan({
        alerts: [alert('vitest', '< 4.1.11', '4.1.11', 'critical')],
        installed: [['vitest', '4.1.10'], ['@vitest/coverage-v8', '4.1.10', { vitest: '4.1.10' }]],
        direct: [['vitest', '4.1.10', '^4.1.10'], ['@vitest/coverage-v8', '4.1.10', '4.1.10']],
        registry: {
          vitest: { '4.1.11': young(DAY) },
          '@vitest/coverage-v8': { '4.1.10': { peers: { vitest: '4.1.10' } }, '4.1.11': { released: ago(DAY), peers: { vitest: '4.1.11' } } },
        },
      });
      assert.deepEqual(result.forced, ['@vitest/coverage-v8@4 4.1.11', 'vitest@4 4.1.11']);
    });

    it('a companion that is just as new waits the package too, unlisted, where nothing is critical', async () => {
      const result = await plan({
        alerts: [alert('vitest', '< 4.1.11', '4.1.11')],
        installed: [['vitest', '4.1.10'], ['@vitest/coverage-v8', '4.1.10', { vitest: '4.1.10' }]],
        registry: {
          vitest: { '4.1.11': {} },
          '@vitest/coverage-v8': { '4.1.10': { peers: { vitest: '4.1.10' } }, '4.1.11': { released: ago(DAY), peers: { vitest: '4.1.11' } } },
        },
      });
      assert.deepEqual(result.forced, []);
      assert.deepEqual(result.stuck, []);
    });

    it('a parent raised only to let the fix in waits while it is a day old and nothing is critical', async () => {
      const result = await plan({
        alerts: [alert('undici', '< 7.1.0', '7.1.0')],
        installed: [['undici', '7.0.0'], ['miniflare', '1.0.0']],
        edges: [['miniflare', '1.0.0', 'undici', '7.0.0']],
        direct: [['miniflare', '1.0.0', '^1.0.0']],
        registry: { undici: { '7.1.0': {} }, miniflare: { '1.0.0': { deps: { undici: '7.0.0' } }, '1.1.0': { released: ago(DAY), deps: { undici: '7.1.0' } } } },
      });
      assert.deepEqual(result.forced, []);
      assert.deepEqual(result.stuck, []);
    });
  });

  describe('a package moves with what it needs, and nothing else moves', () => {
    const vitestWorld = (extra = {}) => ({
      alerts: [alert('vitest', '< 4.1.11', '4.1.11')],
      installed: [['vitest', '4.1.10'], ['@vitest/coverage-v8', '4.1.10', { vitest: '4.1.10' }], ['hono', '4.1.0']],
      direct: [['vitest', '4.1.10', '^4.1.10'], ['@vitest/coverage-v8', '4.1.10', '4.1.10']],
      registry: {
        vitest: { '4.1.11': {} },
        '@vitest/coverage-v8': { '4.1.10': { peers: { vitest: '4.1.10' } }, '4.1.11': { peers: { vitest: '4.1.11' } } },
        hono: { '4.1.0': {}, '4.2.0': {} },
      },
      ...extra,
    });

    it('a companion that must have the same version moves too, and its exact range is edited', async () => {
      const result = await plan(vitestWorld());
      assert.deepEqual(result.forced, ['@vitest/coverage-v8@4 4.1.11', 'vitest@4 4.1.11']);
      assert.deepEqual(result.decided.edits.map((edit) => `${edit.name} ${edit.from} -> ${edit.to}`), ['@vitest/coverage-v8 4.1.10 -> 4.1.11']);
    });

    it('a companion with no such version leaves both out', async () => {
      const world = vitestWorld();
      world.registry['@vitest/coverage-v8'] = { '4.1.10': { peers: { vitest: '4.1.10' } } };
      const result = await plan(world);
      assert.deepEqual(result.forced, []);
      assert.deepEqual(result.stuck.map((line) => `${line.package}: ${line.reason.kind} ${line.reason.detail}`), ['vitest: companion @vitest/coverage-v8']);
    });

    const parentWorld = (registry, direct = [['miniflare', '1.0.0', '^1.0.0']]) => ({
      alerts: [alert('undici', '< 7.1.0', '7.1.0')],
      installed: [['undici', '7.0.0'], ['miniflare', '1.0.0']],
      edges: [['miniflare', '1.0.0', 'undici', '7.0.0']],
      direct,
      registry: { undici: { '7.1.0': {} }, miniflare: registry },
    });

    it('a parent that asks for one exact older version is raised where a newer one with the same first number allows the fix', async () => {
      const result = await plan(parentWorld({ '1.0.0': { deps: { undici: '7.0.0' } }, '1.1.0': { deps: { undici: '7.1.0' } }, '1.2.0': { deps: { undici: '7.1.0' } }, '2.0.0': { deps: { undici: '7.1.0' } } }));
      assert.deepEqual(result.forced, ['miniflare@1 1.2.0', 'undici@7 7.1.0']);
    });

    it('a direct dependency written as one exact version has its range edited', async () => {
      const result = await plan(parentWorld({ '1.0.0': { deps: { undici: '7.0.0' } }, '1.1.0': { deps: { undici: '7.1.0' } } }, [['miniflare', '1.0.0', '1.0.0']]));
      assert.deepEqual(result.decided.edits.map((edit) => `${edit.name} ${edit.from} -> ${edit.to}`), ['miniflare 1.0.0 -> 1.1.0']);
    });

    it('a range is still edited where the package has a second line that is raised too', async () => {
      const result = await plan({
        alerts: [alert('brace-expansion', '>= 5.0.0, < 5.0.12', '5.0.12'), alert('brace-expansion', '< 2.1.7', '2.1.7')],
        installed: [['brace-expansion', '5.0.9'], ['brace-expansion', '2.1.4']],
        direct: [['brace-expansion', '2.1.4', '2.1.4']],
        registry: { 'brace-expansion': { '5.0.12': {}, '2.1.7': {} } },
      });
      assert.deepEqual(result.decided.edits.map((edit) => `${edit.name} ${edit.from} -> ${edit.to}`), ['brace-expansion 2.1.4 -> 2.1.7']);
    });

    it('a range with a mark in front is edited too, also where the package has a second line', async () => {
      const result = await plan({
        alerts: [alert('brace-expansion', '>= 5.0.0, < 5.0.12', '5.0.12'), alert('brace-expansion', '< 2.2.0', '2.2.0')],
        installed: [['brace-expansion', '5.0.9'], ['brace-expansion', '2.1.4']],
        direct: [['brace-expansion', '2.1.4', '~2.1.4']],
        registry: { 'brace-expansion': { '5.0.12': {}, '2.2.0': {} } },
      });
      assert.deepEqual(result.decided.edits.map((edit) => `${edit.name} ${edit.from} -> ${edit.to}`), ['brace-expansion ~2.1.4 -> ~2.2.0']);
    });

    it('with no parent that allows it, it is left out and the parent is named', async () => {
      const result = await plan(parentWorld({ '1.0.0': { deps: { undici: '7.0.0' } }, '2.0.0': { deps: { undici: '7.1.0' } } }));
      assert.deepEqual(result.forced, []);
      assert.deepEqual(result.stuck.map((line) => `${line.package}: ${line.reason.kind} ${line.reason.detail}`), ['undici: parent miniflare']);
    });

    it('a parent that is patched at one exact version cannot be raised, and the patch is named', async () => {
      const world = parentWorld({ '1.0.0': { deps: { undici: '7.0.0' } }, '1.1.0': { deps: { undici: '7.1.0' } } });
      const result = await plan({ ...world, patched: [{ name: 'miniflare', version: '1.0.0' }] });
      assert.deepEqual(result.forced, []);
      assert.deepEqual(result.stuck.map((line) => `${line.package}: ${line.reason.kind} ${line.reason.detail}`), ['undici: patched miniflare@1.0.0']);
    });

    it('the package itself patched at one exact version is left out, naming the patch', async () => {
      const result = await plan({
        alerts: [alert('wrangler', '< 4.129.0', '4.129.0')],
        installed: [['wrangler', '4.128.0']],
        direct: [['wrangler', '4.128.0', '^4.128.0']],
        registry: { wrangler: { '4.129.0': {} } },
        patched: [{ name: 'wrangler', version: '4.128.0' }],
      });
      assert.deepEqual(result.forced, []);
      assert.deepEqual(result.stuck.map((line) => `${line.package}: ${line.reason.kind} ${line.reason.detail}`), ['wrangler: patched wrangler@4.128.0']);
    });

    it('a patch further up the chain of parents is named, and nothing moves for it', async () => {
      const result = await plan({
        alerts: [alert('undici', '< 7.1.0', '7.1.0')],
        installed: [['undici', '7.0.0'], ['miniflare', '1.0.0'], ['wrangler', '4.128.0']],
        edges: [['miniflare', '1.0.0', 'undici', '7.0.0'], ['wrangler', '4.128.0', 'miniflare', '1.0.0']],
        direct: [['wrangler', '4.128.0', '^4.128.0']],
        registry: {
          undici: { '7.1.0': {} },
          miniflare: { '1.0.0': { deps: { undici: '7.0.0' } }, '1.1.0': { deps: { undici: '7.1.0' } } },
          wrangler: { '4.128.0': { deps: { miniflare: '1.0.0' } }, '4.129.0': { deps: { miniflare: '1.1.0' } } },
        },
        patched: [{ name: 'wrangler', version: '4.128.0' }],
      });
      assert.deepEqual(result.forced, []);
      assert.deepEqual(result.stuck.map((line) => `${line.package}: ${line.reason.kind} ${line.reason.detail}`), ['undici: patched wrangler@4.128.0']);
    });

    it('a package an alert does not touch is not moved', async () => {
      const result = await plan(vitestWorld());
      assert.ok(!result.forced.some((entry) => entry.startsWith('hono')));
    });
  });

  describe('only fixes that hold are claimed: what the lockfile still holds after resolving is listed', () => {
    it('a vulnerable version still there after resolving is listed, not claimed as fixed', async () => {
      const result = await plan({
        alerts: [alert('hono', '< 4.2.0', '4.2.0')],
        installed: [['hono', '4.1.0']],
        registry: { hono: { '4.2.0': {} } },
        after: 'unchanged',
      });
      assert.deepEqual(result.forced, ['hono@4 4.2.0']);
      assert.deepEqual(result.stuck.map((line) => `${line.package} ${line.line}: ${line.reason.kind} partly=${line.partly}`), ['hono 4: parent partly=false']);
      assert.deepEqual(appliedMoves(result.decided.forced, result.before, result.resolved), []);
    });

    it('one of two copies fixed is listed as partly stuck', async () => {
      const result = await plan({
        alerts: [alert('undici', '< 7.1.0', '7.1.0')],
        installed: [['undici', '7.0.0'], ['undici', '7.0.5']],
        registry: { undici: { '7.1.0': {} } },
        after: { installed: [['undici', '7.1.0'], ['undici', '7.0.5']] },
      });
      assert.deepEqual(result.stuck.map((line) => `${line.package} ${line.line}: partly=${line.partly}`), ['undici 7: partly=true']);
      assert.deepEqual(appliedMoves(result.decided.forced, result.before, result.resolved), [{ name: 'undici', line: '7', from: ['7.0.0'], to: ['7.1.0'] }]);
    });

    it('a fixed lockfile lists nothing', async () => {
      const result = await plan({
        alerts: [alert('hono', '< 4.2.0', '4.2.0')],
        installed: [['hono', '4.1.0']],
        registry: { hono: { '4.2.0': {} } },
      });
      assert.deepEqual(result.stuck, []);
    });

    it('a copy above the fix is kept, never taken down by the force', async () => {
      const result = await plan({
        alerts: [alert('undici', '< 7.1.0', '7.1.0')],
        installed: [['undici', '7.0.0'], ['undici', '7.5.0']],
        registry: { undici: { '7.1.0': {}, '7.5.0': {} } },
      });
      assert.deepEqual(result.forced, ['undici@7 7.5.0']);
    });
  });
});

describe('Harness Monitor', () => {
  describe('the packages that move together are one unit, so a search never splits them', () => {
    const summary = (decided) => decided.units.map((unit) => ({ owners: unit.owners.map((owner) => `${owner.package}@${owner.line} ${owner.version}`), members: unit.members.map((member) => `${member.name}@${member.line} ${member.version}`) }));

    it('a package and its companion are one unit, and the one with the alert owns it', async () => {
      const result = await plan({
        alerts: [alert('vitest', '< 4.1.11', '4.1.11')],
        installed: [['vitest', '4.1.10'], ['@vitest/coverage-v8', '4.1.10', { vitest: '4.1.10' }]],
        registry: {
          vitest: { '4.1.11': {} },
          '@vitest/coverage-v8': { '4.1.10': { peers: { vitest: '4.1.10' } }, '4.1.11': { peers: { vitest: '4.1.11' } } },
        },
      });
      assert.deepEqual(summary(result.decided), [{ owners: ['vitest@4 4.1.11'], members: ['@vitest/coverage-v8@4 4.1.11', 'vitest@4 4.1.11'] }]);
    });

    it('two packages with nothing in common are two units', async () => {
      const result = await plan({
        alerts: [alert('hono', '< 4.2.0', '4.2.0'), alert('zod', '< 4.6.6', '4.6.6')],
        installed: [['hono', '4.1.0'], ['zod', '4.6.0']],
        registry: { hono: { '4.2.0': {} }, zod: { '4.6.6': {} } },
      });
      assert.deepEqual(summary(result.decided).map((unit) => unit.owners), [['hono@4 4.2.0'], ['zod@4 4.6.6']]);
    });

    it('two packages that need the same raised parent are one unit with the parent in it', async () => {
      const result = await plan({
        alerts: [alert('left', '< 1.1.0', '1.1.0'), alert('right', '< 1.1.0', '1.1.0')],
        installed: [['parent', '1.0.0'], ['left', '1.0.0'], ['right', '1.0.0']],
        edges: [['parent', '1.0.0', 'left', '1.0.0'], ['parent', '1.0.0', 'right', '1.0.0']],
        direct: [['parent', '1.0.0', '1.0.0']],
        registry: {
          parent: { '1.0.0': { deps: { left: '1.0.0', right: '1.0.0' } }, '1.1.0': { deps: { left: '^1.1.0', right: '^1.1.0' } } },
          left: { '1.1.0': {} },
          right: { '1.1.0': {} },
        },
      });
      assert.deepEqual(summary(result.decided), [{ owners: ['left@1 1.1.0', 'right@1 1.1.0'], members: ['left@1 1.1.0', 'parent@1 1.1.0', 'right@1 1.1.0'] }]);
      assert.equal(result.decided.units[0].edits.length, 1);
    });
  });

  describe('a package at fault is left out of the night’s set, with the reason it was left out for', () => {
    it('is left out without a round, listed with what was remembered, while the others go in', async () => {
      const remembered = { kind: 'at-fault', version: '4.6.6', date: '2026-12-17', url: 'https://github.com/o/r/actions/runs/9' };
      const seen = [];
      const result = await plan({
        alerts: [alert('hono', '< 4.2.0', '4.2.0'), alert('zod', '< 4.6.6', '4.6.6')],
        installed: [['hono', '4.1.0'], ['zod', '4.6.0']],
        registry: { hono: { '4.2.0': {} }, zod: { '4.6.6': {} } },
        held: (group) => {
          seen.push(group);
          return group.group === 'zod@4' ? remembered : null;
        },
      });
      assert.deepEqual(result.forced, ['hono@4 4.2.0']);
      assert.deepEqual(result.stuck.map((line) => [line.package, line.reason.kind, line.reason.version]), [['zod', 'at-fault', '4.6.6']]);
      assert.deepEqual(seen.map((group) => [group.group, group.version]), [['hono@4', '4.2.0'], ['zod@4', '4.6.6']]);
    });
  });
});