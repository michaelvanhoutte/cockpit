//
// Judging against a real repository: the diff is git's own, the limit file is read from disk.
//

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { LIMIT_FILE, judgeChange, keepTimes } from './test-times-run.mjs';
import { recordOf } from './test-times.mjs';

const TEST = `describe('Triage', () => {
  it('first', () => {
    expect(1).toBe(1);
  });

  it.each([
    { a: 1 },
    { a: 2 },
  ])('adds $a', ({ a }) => {
    expect(a).toBeGreaterThan(0);
  });
});
`;

function repository(work) {
  const root = mkdtempSync(join(tmpdir(), 'cockpit-times-test-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@invalid', ...args], { cwd: root, encoding: 'utf8' });
  try {
    git('init', '-q');
    mkdirSync(join(root, 'apps/harness-monitor/src'), { recursive: true });
    writeFileSync(join(root, LIMIT_FILE), JSON.stringify({ backendOrScreenTestSeconds: 1, browserTestSeconds: 15 }));
    writeFileSync(join(root, 'a.test.ts'), TEST);
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    return work(root, git.bind(null), git('rev-parse', 'HEAD').trim());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const slow = (name, line) => recordOf({ kind: 'vitest', suite: '@cockpit/web', file: 'a.test.ts', line, name, ms: 2000 });

describe('the tests a change adds or edits are judged from git’s own diff', () => {
  it('fails a slow test whose body was edited, and passes the slow one beside it that was not', () => {
    repository((root, git, base) => {
      writeFileSync(join(root, 'a.test.ts'), TEST.replace('expect(1).toBe(1);', 'expect(2).toBe(2);'));
      const warnings = [];
      const said = [];
      const text = judgeChange({ root, mergeBase: base, warn: (m) => warnings.push(m), say: (m) => said.push(m), records: [slow('Triage > first', 2), slow('Triage > adds 1', 9), slow('Triage > adds 2', 9)] });
      assert.match(text, /a\.test\.ts › Triage > first took 2\.0 s/);
      assert.doesNotMatch(text, /adds \d/);
      assert.deepEqual(warnings, []);
      assert.match(said[0], /^1 timed test is .* 1 over it\.$/);
    });
  });

  it('fails every row of a table when a row is edited', () => {
    repository((root, git, base) => {
      writeFileSync(join(root, 'a.test.ts'), TEST.replace('{ a: 2 }', '{ a: 3 }'));
      const text = judgeChange({ root, mergeBase: base, warn: () => {}, records: [slow('Triage > first', 2), slow('Triage > adds 1', 9), slow('Triage > adds 2', 9)] });
      assert.match(text, /adds 1/);
      assert.match(text, /adds 2/);
      assert.doesNotMatch(text, /first/);
    });
  });

  it('judges a new file in full and nothing where the diff is empty', () => {
    repository((root, git, base) => {
      assert.equal(judgeChange({ root, mergeBase: base, warn: () => {}, records: [slow('Triage > first', 2)] }), null);
      writeFileSync(join(root, 'b.test.ts'), TEST);
      git('add', 'b.test.ts');
      const text = judgeChange({ root, mergeBase: base, warn: () => {}, records: [{ ...slow('Triage > first', 2), file: 'b.test.ts' }] });
      assert.match(text, /b\.test\.ts › Triage > first/);
    });
  });

  it('judges only the edited test of a file that was also renamed', () => {
    repository((root, git, base) => {
      git('mv', 'a.test.ts', 'moved é.test.ts');
      const moved = (name, line) => ({ ...slow(name, line), file: 'moved é.test.ts' });
      const records = [moved('Triage > first', 2), moved('Triage > adds 1', 9)];
      assert.equal(judgeChange({ root, mergeBase: base, warn: () => {}, records }), null);
      writeFileSync(join(root, 'moved é.test.ts'), TEST.replace('expect(1).toBe(1);', 'expect(2).toBe(2);'));
      const text = judgeChange({ root, mergeBase: base, warn: () => {}, records });
      assert.match(text, /Triage > first/);
      assert.doesNotMatch(text, /adds 1/);
    });
  });

  it('warns, and does not fail, where it cannot judge', () => {
    const warnings = [];
    assert.equal(judgeChange({ root: tmpdir(), mergeBase: null, warn: (m) => warnings.push(m), records: [] }), null);
    assert.match(warnings[0], /were not judged for their time/);
  });
});

describe('keeping the times', () => {
  it('writes the records, and warns where it cannot', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-times-keep-'));
    try {
      assert.equal(keepTimes(join(dir, 'x', 'times.json'), [], () => {}), true);
      const warnings = [];
      assert.equal(keepTimes(join(dir, 'x', 'times.json', 'inside'), [], (m) => warnings.push(m)), false);
      assert.equal(warnings.length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
