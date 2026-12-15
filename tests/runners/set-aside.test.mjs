//
// Integration tests for the set-aside list (scripts/lib/set-aside.mjs) in the two runners: "Tests: an unreliable test
// keeps turning main red until someone fixes it: set it aside the same day, and delete it after two weeks without a
// fix" (issue 2354). Each case starts a real Vitest or Playwright in a throwaway folder, on the plugin and the fixture
// the repository itself uses, because only a real runner proves the skip happens and the round's verdict follows it.
// The rules over the list's lines are asserted in scripts/lib/set-aside.test.mjs.
//
// At the root, as `tests/lint` is: it needs the installed runners.
//

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const pluginUrl = pathToFileURL(join(repoRoot, 'scripts/lib/vitest-set-aside.mjs')).href;
const fixturePath = join(repoRoot, 'scripts/lib/playwright-set-aside.mjs');
const reporterPath = join(repoRoot, 'scripts/lib/playwright-set-aside-reporter.mjs');
const vitestCli = join(createRequire(join(repoRoot, 'packages/shared/package.json')).resolve('vitest/package.json'), '..', 'vitest.mjs');
const playwrightCli = join(repoRoot, 'node_modules/@playwright/test/cli.js');

const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-set-aside-'));
  made.push(dir);
  return dir;
};

function run(args, cwd, env = {}) {
  return new Promise((resolve) => {
    // NODE_TEST_CONTEXT would make a runner started here think it was nested in this one.
    const { NODE_TEST_CONTEXT: _nested, ...inherited } = process.env;
    const child = spawn(process.execPath, args, { cwd, env: { ...inherited, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    // CI colours what a runner prints, which would split the words the cases look for.
    child.on('close', (status) => resolve({ status, output: output.replace(/\u001b\[[0-9;]*m/g, '') }));
  });
}

const line = (file, name, issue = 2354) => JSON.stringify({ file, name, issue, since: '2026-12-15' });

/** Writes the list the runs read and returns the variable that points them at it; `text` null leaves no file at all. */
function listOf(dir, text) {
  const file = join(dir, 'set-aside.jsonl');
  if (text !== null) writeFileSync(file, text);
  return { COCKPIT_SET_ASIDE_LIST: file };
}

/**
 * A Vitest project with two files holding the same failing test, and a second failing test and a passing one in the
 * first: nothing passes unless the list leaves out every one that fails.
 */
function vitestProject(dir) {
  writeFileSync(join(dir, 'package.json'), '{"name":"@scratch/pkg","private":true}');
  writeFileSync(join(dir, 'vitest.config.mjs'), `import { setAsidePlugin } from ${JSON.stringify(pluginUrl)};\nexport default { plugins: [setAsidePlugin()], test: { globals: true } };`);
  const failing = ["describe('Triage', () => {", "  describe('a dismissed item', () => {", "    test('leaves the lists', () => { expect(1).toBe(2); });", '  });'];
  writeFileSync(join(dir, 'first.test.mjs'), [...failing, "  test('keeps another', () => { expect(1).toBe(2); });", "  test('is fine', () => {});", '});'].join('\n'));
  writeFileSync(join(dir, 'second.test.mjs'), [...failing, '});'].join('\n'));
}

const leavesTheLists = 'Triage > a dismissed item > leaves the lists';
const keepsAnother = 'Triage > keeps another';

describe('A test on the list does not count in a Vitest round, and every other test does', () => {
  it('passes a round whose only failing tests are on the list, and names them as set aside', async () => {
    const dir = scratch();
    vitestProject(dir);
    const list = [line('first.test.mjs', leavesTheLists, 11), line('first.test.mjs', keepsAnother, 12), line('second.test.mjs', leavesTheLists, 13)].join('\n');
    const result = await run([vitestCli, 'run'], dir, listOf(dir, list));
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /Set aside: 3 on the list, 3 left out of this run/);
    assert.match(result.output, /first\.test\.mjs: Triage > a dismissed item > leaves the lists \(issue 11, since 2026-12-15\)/);
    assert.match(result.output, /second\.test\.mjs: .*\(issue 13/);
  });

  it('fails a round when a failing test beside the listed one is not on the list', async () => {
    const dir = scratch();
    vitestProject(dir);
    const list = [line('first.test.mjs', leavesTheLists), line('second.test.mjs', leavesTheLists)].join('\n');
    const result = await run([vitestCli, 'run'], dir, listOf(dir, list));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /Set aside: 2 on the list, 2 left out of this run/);
    assert.match(result.output, /FAIL .*first\.test\.mjs > Triage > keeps another/);
    assert.doesNotMatch(result.output, /FAIL .*leaves the lists/);
  });

  it('still counts a test of the same name in another file', async () => {
    const dir = scratch();
    vitestProject(dir);
    const list = [line('first.test.mjs', leavesTheLists), line('first.test.mjs', keepsAnother)].join('\n');
    const result = await run([vitestCli, 'run'], dir, listOf(dir, list));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL .*second\.test\.mjs > Triage > a dismissed item > leaves the lists/);
    assert.doesNotMatch(result.output, /FAIL .*first\.test\.mjs/);
  });

  for (const { situation, text } of [
    { situation: 'the list is missing', text: null },
    { situation: 'a line of the list cannot be read', text: `${line('first.test.mjs', leavesTheLists)}\n{"file": "second.test.mjs", "name": "x"` },
    { situation: 'a line of the list has no ticket', text: JSON.stringify({ file: 'first.test.mjs', name: leavesTheLists, since: '2026-12-15' }) },
  ]) {
    it(`skips nothing where ${situation}, and says so`, async () => {
      const dir = scratch();
      vitestProject(dir);
      const result = await run([vitestCli, 'run'], dir, listOf(dir, text));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL .*first\.test\.mjs > Triage > a dismissed item > leaves the lists/);
      assert.match(result.output, /no test is set aside/);
    });
  }

  it('runs only the listed tests where the run asks for them, as the nightly run does', async () => {
    const dir = scratch();
    vitestProject(dir);
    const result = await run([vitestCli, 'run', '--reporter=verbose'], dir, { ...listOf(dir, line('second.test.mjs', leavesTheLists)), COCKPIT_SET_ASIDE: 'only' });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /second\.test\.mjs > Triage > a dismissed item > leaves the lists/);
    assert.match(result.output, /Tests\s+1 failed \| 3 skipped/);
    assert.match(result.output, /Only the listed tests ran/);
  });
});

/**
 * A Playwright project whose tests use the repository's fixture: two files hold the same failing test. They are
 * TypeScript with no package.json beside them, as the real tests are, so Playwright loads them and the fixture as
 * CommonJS, while the reporter is an ES module: a module the two share must load both ways in one process.
 */
function playwrightProject(dir) {
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync(join(repoRoot, 'node_modules', '@playwright'), join(dir, 'node_modules', '@playwright'), 'junction');
  writeFileSync(
    join(dir, 'playwright.config.mjs'),
    `export default { testDir: 'tests', testMatch: '*.pw.ts', projects: [{ name: 'desktop' }, { name: 'phone' }], reporter: [['list'], [${JSON.stringify(reporterPath)}]] };`,
  );
  mkdirSync(join(dir, 'tests'));
  const head = ["import { test as base } from '@playwright/test';", `import { setAsideFixture } from ${JSON.stringify(fixturePath)};`, 'const test = base.extend({ setAside: setAsideFixture });'];
  const failing = ["test.describe('Capture', () => {", "  test('a thought is kept', async () => { throw new Error('boom'); });"];
  writeFileSync(join(dir, 'tests', 'first.pw.ts'), [...head, ...failing, "  test('a thought is shown', async () => { throw new Error('boom'); });", "  test('a thought is fine', async () => {});", '});'].join('\n'));
  writeFileSync(join(dir, 'tests', 'second.pw.ts'), [...head, ...failing, '});'].join('\n'));
}

const kept = 'Capture > a thought is kept';
const shown = 'Capture > a thought is shown';
const first = 'tests/first.pw.ts';
const second = 'tests/second.pw.ts';

describe('A test on the list does not count in a Playwright round, and every other test does', () => {
  it('passes a round whose only failing tests are on the list, on both devices, and names them as set aside', async () => {
    const dir = scratch();
    playwrightProject(dir);
    const list = [line(first, kept, 21), line(first, shown, 22), line(second, kept, 23)].join('\n');
    const result = await run([playwrightCli, 'test'], dir, listOf(dir, list));
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /2 passed/);
    assert.match(result.output, /6 skipped/);
    assert.match(result.output, /Set aside: 3 on the list, 3 left out of this run/);
    assert.match(result.output, /first\.pw\.ts: Capture > a thought is kept \(issue 21, since 2026-12-15\)/);
  });

  it('fails a round when a failing test beside the listed one is not on the list', async () => {
    const dir = scratch();
    playwrightProject(dir);
    const result = await run([playwrightCli, 'test'], dir, listOf(dir, [line(first, kept), line(second, kept)].join('\n')));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /a thought is shown/);
    assert.match(result.output, /2 failed/);
    assert.doesNotMatch(result.output, /^\s+[x✘]\s+\d+ .*a thought is kept/m);
  });

  it('still counts a test of the same name in another file', async () => {
    const dir = scratch();
    playwrightProject(dir);
    const result = await run([playwrightCli, 'test'], dir, listOf(dir, [line(first, kept), line(first, shown)].join('\n')));
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /^\s+[x✘]\s+\d+ .*second\.pw\.ts.*a thought is kept/m);
    assert.doesNotMatch(result.output, /^\s+[x✘]\s+\d+ .*first\.pw\.ts/m);
  });

  for (const { situation, text } of [
    { situation: 'the list is missing', text: null },
    { situation: 'a line of the list cannot be read', text: `${line(first, kept)}\nnot json` },
  ]) {
    it(`skips nothing where ${situation}`, async () => {
      const dir = scratch();
      playwrightProject(dir);
      const result = await run([playwrightCli, 'test'], dir, listOf(dir, text));
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /6 failed/);
      assert.match(result.output, /no test is set aside/);
    });
  }

  it('runs only the listed tests where the run asks for them, as the nightly run does', async () => {
    const dir = scratch();
    playwrightProject(dir);
    const result = await run([playwrightCli, 'test'], dir, { ...listOf(dir, line(second, kept)), COCKPIT_SET_ASIDE: 'only' });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /2 failed/);
    assert.match(result.output, /6 skipped/);
  });
});
