//
// Unit tests for the Test runners' coverage as one file per package
// (scripts/lib/coverage-merge.mjs), the fourth rule of issue 2228.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { mergeCoverage, mergeCoverageParts } from './coverage-merge.mjs';

const at = (line) => ({ start: { line, column: 0 }, end: { line, column: 10 } });

/** An istanbul entry for one file: two statements, one function, one branch of two paths. */
const entry = ({ s = [0, 0], f = [0], b = [[0, 0]] } = {}, path = '/repo/apps/api/src/a.ts') => ({
  path,
  statementMap: { 0: at(1), 1: at(2) },
  fnMap: { 0: { name: 'go', decl: at(1), loc: at(1) } },
  branchMap: { 0: { type: 'if', loc: at(2), locations: [at(2), at(3)] } },
  s: { 0: s[0], 1: s[1] },
  f: { 0: f[0] },
  b: { 0: b[0] },
});

describe('On main, coverage is one file per package, as before', () => {
  it('a line hit on one runner only reads as hit', () => {
    const merged = mergeCoverage([{ '/a.ts': entry({ s: [3, 0] }) }, { '/a.ts': entry({ s: [0, 0] }) }]);
    assert.equal(merged['/a.ts'].s[0], 3);
    assert.equal(merged['/a.ts'].s[1], 0);
  });

  it('a line hit on two runners has the hits added, functions and branch paths too', () => {
    const merged = mergeCoverage([{ '/a.ts': entry({ s: [2, 1], f: [4], b: [[1, 0]] }) }, { '/a.ts': entry({ s: [5, 0], f: [1], b: [[2, 7]] }) }]);
    assert.deepEqual(merged['/a.ts'].s, { 0: 7, 1: 1 });
    assert.deepEqual(merged['/a.ts'].f, { 0: 5 });
    assert.deepEqual(merged['/a.ts'].b, { 0: [3, 7] });
  });

  it('a source file only one runner loaded is kept as it was', () => {
    const only = entry({ s: [1, 1] }, '/repo/apps/api/src/b.ts');
    const merged = mergeCoverage([{ '/a.ts': entry() }, { '/b.ts': only }]);
    assert.deepEqual(Object.keys(merged).sort(), ['/a.ts', '/b.ts']);
    assert.deepEqual(merged['/b.ts'], only);
  });

  it('a branch no runner took still reads as not taken', () => {
    const merged = mergeCoverage([{ '/a.ts': entry({ b: [[3, 0]] }) }, { '/a.ts': entry({ b: [[1, 0]] }) }]);
    assert.deepEqual(merged['/a.ts'].b[0], [4, 0]);
  });

  it('a file two runners instrumented differently keeps the entry that hit more, names the file, and leaves every other file merged', () => {
    const other = { ...entry({ s: [4, 1] }), statementMap: { 0: at(9), 1: at(10) } };
    const named = [];
    const merged = mergeCoverage(
      [
        { '/a.ts': entry({ s: [1, 0] }), '/b.ts': entry({ s: [1, 0] }) },
        { '/a.ts': other, '/b.ts': entry({ s: [2, 0] }) },
      ],
      (path) => named.push(path),
    );
    assert.deepEqual(merged['/a.ts'], other);
    assert.deepEqual(named, ['/a.ts']);
    assert.equal(merged['/b.ts'].s[0], 3);
  });

  it('a package that ran on one runner comes out as it went in, and each package\'s file is merged from its own parts', () => {
    const shared = { '/shared.ts': entry({ s: [1, 1] }) };
    const merged = mergeCoverageParts([
      { path: 'apps/api/coverage/coverage-final.json', coverage: { '/a.ts': entry({ s: [1, 0] }) } },
      { path: 'packages/shared/coverage/coverage-final.json', coverage: shared },
      { path: 'apps/api/coverage/coverage-final.json', coverage: { '/a.ts': entry({ s: [0, 2] }) } },
      { path: 'apps/api/coverage/coverage-final.json', coverage: { '/a.ts': entry({ s: [1, 1] }) } },
    ]);
    assert.deepEqual(Object.keys(merged), ['apps/api/coverage/coverage-final.json', 'packages/shared/coverage/coverage-final.json']);
    assert.deepEqual(merged['packages/shared/coverage/coverage-final.json'], shared);
    assert.deepEqual(merged['apps/api/coverage/coverage-final.json']['/a.ts'].s, { 0: 2, 1: 3 });
  });
});
