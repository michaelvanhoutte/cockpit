//
// Unit test over scripts/lib/dependency-lockfile.mjs: how the nightly dependency
// fixes read the lockfile and the workspace settings without installing
// anything, there being no YAML package to ask ("Open one pull request a night
// with every fix that can be applied, and list the rest", issue 2420).
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { editRange, overridesBlock, parseLockfile, patchedPackages } from './dependency-lockfile.mjs';

describe('Harness Monitor', () => {
  describe('the dependency fixes read the lockfile and the workspace settings without installing', () => {
    const LOCK = `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      vitest:
        specifier: ^4.1.10
        version: 4.1.10(@types/node@26.4.0)
      '@cockpit/shared':
        specifier: workspace:*
        version: link:packages/shared

  apps/api:
    dependencies:
      hono:
        specifier: ^4.0.0
        version: 4.13.1

packages:

  hono@4.13.1:
    resolution: {integrity: sha512-x}

  '@vitest/coverage-v8@4.1.10':
    resolution: {integrity: sha512-y}
    peerDependencies:
      vitest: 4.1.10

snapshots:

  hono@4.13.1: {}

  '@vitest/coverage-v8@4.1.10(vitest@4.1.10)':
    dependencies:
      hono: 4.13.1
`;

    it('lists each installed version with what it asks of its peers', () => {
      const lock = parseLockfile(LOCK);
      assert.deepEqual(lock.installed.get('@vitest/coverage-v8'), [{ version: '4.1.10', peers: { vitest: '4.1.10' } }]);
      assert.deepEqual(lock.installed.get('hono').map((copy) => copy.version), ['4.13.1']);
    });

    it('lists who depends on a version, and where a workspace asks for it directly', () => {
      const lock = parseLockfile(LOCK);
      assert.deepEqual(lock.parents.get('hono@4.13.1'), [{ name: '@vitest/coverage-v8', version: '4.1.10' }]);
      assert.deepEqual(lock.direct.get('vitest'), [{ importer: '.', section: 'devDependencies', specifier: '^4.1.10', version: '4.1.10' }]);
      assert.equal(lock.direct.has('@cockpit/shared'), false);
    });

    it('reads which packages are patched at one exact version', () => {
      const text = `packages:\n  - apps/*\n\n# a comment\npatchedDependencies:\n  wrangler@4.128.0: patches/wrangler@4.128.0.patch\n\nonlyBuiltDependencies:\n  - esbuild\n`;
      assert.deepEqual(patchedPackages(text), [{ name: 'wrangler', version: '4.128.0' }]);
    });

    it('edits one range in a package.json and touches nothing else', () => {
      const text = '{\n  "devDependencies": {\n    "@vitest/coverage-v8": "4.1.10",\n    "vitest": "^4.1.10"\n  }\n}\n';
      assert.equal(editRange(text, '@vitest/coverage-v8', '4.1.10', '4.1.12'), text.replace('"4.1.10",', '"4.1.12",'));
      assert.throws(() => editRange(text, 'hono', '^4.0.0', '^4.1.0'), /not written as/);
    });

    it('edits the range where it is a dependency, never the same text in the peers or the overrides', () => {
      const text = '{\n  "peerDependencies": {\n    "zod": "^4.0.0"\n  },\n  "dependencies": {\n    "zod": "^4.0.0"\n  },\n  "pnpm": {\n    "overrides": {\n      "zod": "^4.0.0"\n    }\n  }\n}\n';
      const edited = editRange(text, 'zod', '^4.0.0', '^4.1.0');
      assert.equal(JSON.parse(edited).dependencies.zod, '^4.1.0');
      assert.equal(JSON.parse(edited).peerDependencies.zod, '^4.0.0');
      assert.equal(JSON.parse(edited).pnpm.overrides.zod, '^4.0.0');
    });

    it('writes the forced versions as overrides', () => {
      assert.equal(overridesBlock([{ name: 'hono', line: '4', version: '4.13.16' }]), "\noverrides:\n  'hono@4': '4.13.16'\n");
    });
  });
});
