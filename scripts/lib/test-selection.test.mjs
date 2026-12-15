import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isTsconfig, SPECS } from './test-selection.mjs';

describe('what the browser-test selection shares', () => {
  it('names a tsconfig at any depth, with or without a dotted suffix, and nothing else', () => {
    for (const path of ['tsconfig.json', 'apps/api/tsconfig.json', 'tsconfig.base.json', 'tsconfig-build.json']) assert.equal(isTsconfig(path), true, path);
    for (const path of ['apps/api/tsconfig.ts', 'apps/web/my-tsconfig.json', 'package.json']) assert.equal(isTsconfig(path), false, path);
  });

  it('holds the specs folder the selections test against', () => {
    assert.equal(SPECS, 'tests/e2e/');
  });
});
