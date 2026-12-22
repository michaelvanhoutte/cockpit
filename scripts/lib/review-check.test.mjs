import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { branchHistory, judgeReviews } from './review-check.mjs';
import { BLOCK_END, BLOCK_START } from './session-record.mjs';
import { isSecurityPath } from './what-changed.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const packages = [{ name: '@cockpit/web', dir: 'apps/web' }];
const MICHAEL = { login: 'somebody', type: 'User' };

const [A, B, C, GONE] = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(40));
const ORDER = [A, B, C];

const PRODUCT = 'apps/web/src/app.ts';
const TEST = 'apps/web/tests/unit/app.test.ts';
const DOC = 'docs/product/items.md';
const STORED = 'apps/api/migrations/0099_x.sql';
const SECURITY = 'apps/api/src/auth/session.ts';

/** A body whose record holds these marks. */
const record = (...marks) => ['Text', BLOCK_START, '### Session record', '', ...marks.map((mark) => `- 2026-12-22T10:00:00.000Z ${mark}`), BLOCK_END].join('\n');
const code = (level, commit) => [`review-start code-review ${level}:${commit}`, `review-end code-review ${level}:0`];
const security = (level, commit) => [`review-start security-review ${level}:${commit}`, `review-end security-review ${level}:0`];

/** Commits A, B and C in that order; `fixes` says what B and C changed, and `size` how much A held. */
const history = (fixes = {}, size = 100) => ({
  has: (commit) => ORDER.includes(commit),
  changes: (from, to = C) => ORDER.slice(ORDER.indexOf(from) + 1, ORDER.indexOf(to) + 1).flatMap((commit) => fixes[commit] ?? []),
  size: () => size,
});
const judge = ({ paths = [PRODUCT], body, fixes, size, author = MICHAEL }) => judgeReviews({ paths, packages, body, author, history: history(fixes, size) });

/** Runs a table: `says` is what the lines hold, and a case without it passes. */
function cases(rows) {
  for (const { situation, says, ...input } of rows) {
    it(`${situation}: ${says === undefined ? 'passes' : 'fails'}`, () => {
      const { passed, lines } = judge(input);
      assert.equal(passed, says === undefined, lines.join('\n'));
      if (says !== undefined) assert.match(lines.join('\n'), says);
    });
  }
}

describe('A pull request passes only with the reviews its change needs', () => {
  cases([
    { situation: 'no description', body: null, says: /^Run \/code-review at high: the record holds no code review\.$/ },
    { situation: 'a description without a record', body: 'I reviewed it, promise', says: /holds no code review/ },
    { situation: 'half a record', body: `${BLOCK_START}\n${code('high', C).join('\n')}`, says: /cannot be read.*\nRun \/code-review at high/ },
    { situation: 'the level it needs', body: record(...code('high', C)) },
    { situation: 'a higher level', body: record(...code('xhigh', C)) },
    { situation: 'a lower level', body: record(...code('medium', C)), says: /Run \/code-review at high: the last code review ran at medium/ },
    { situation: 'stored data reviewed at high', paths: [STORED], body: record(...code('high', C)), says: /at xhigh: the last code review ran at high/ },
    { situation: 'a review started and never ended', body: record(`review-start code-review high:${C}`), says: /started and never finished/ },
    { situation: 'a review that does not say what it read', body: record('review-start code-review high', 'review-end code-review high:0'), says: /does not say which commit/ },
    { situation: 'a security path with both reviews', paths: [SECURITY], body: record(...code('high', C), ...security('high', C)) },
    { situation: 'a security path without its security review', paths: [SECURITY], body: record(...code('high', C)), says: /^Run \/security-review at high: the record holds no security review\.$/ },
    { situation: 'a security path without its code review', paths: [SECURITY], body: record(...security('high', C)), says: /^Run \/code-review at high/ },
    { situation: 'documentation reviewed at low', paths: [DOC], body: record(...code('low', C)) },
    { situation: 'documentation not reviewed', paths: [DOC], body: 'Typo', says: /Run \/code-review at low/ },
    { situation: 'tests reviewed at medium', paths: [TEST], body: record(...code('medium', C)) },
    { situation: 'a record with Windows line ends', body: record(...code('high', C)).replaceAll('\n', '\r\n') },
  ]);

  it('names both reviews where both are missing', () => {
    assert.equal(judge({ paths: [SECURITY], body: '' }).lines.length, 2);
  });
});

describe('A review covers the last commit only as far as the rule allows', () => {
  const reviewed = record(...code('high', A));
  const small = { path: PRODUCT, lines: 5 };
  cases([
    { situation: 'nothing changed since', body: reviewed },
    { situation: 'only documents and tests changed since, however many lines', body: reviewed, fixes: { [B]: [{ path: DOC, lines: 900 }, { path: TEST, lines: 900 }] } },
    { situation: 'product code changed since, without a recheck', body: reviewed, fixes: { [B]: [small] }, says: /^Recheck the fixes with \/code-review: product code changed after the code review of aaaaaaa/ },
    { situation: 'product code changed since, with a recheck', body: record(...code('high', A), ...code('low', B)), fixes: { [B]: [small] } },
    { situation: 'a small fix after the recheck', body: record(...code('high', A), ...code('low', B)), fixes: { [B]: [small], [C]: [small] } },
    { situation: 'a second review of the same commit before the fix', body: record(...code('high', A), ...code('low', A)), fixes: { [B]: [small] }, says: /Recheck/ },
    { situation: 'a recheck that was never finished', body: record(...code('high', A), `review-start code-review low:${B}`), fixes: { [B]: [small] }, says: /Recheck/ },
    { situation: 'a recheck that only read a changed document', body: record(...code('high', A), ...code('low', B)), fixes: { [B]: [{ path: DOC, lines: 3 }], [C]: [small] }, says: /Recheck/ },
    { situation: 'a stored-data path changed since, even with a recheck', paths: [PRODUCT, STORED], body: record(...code('xhigh', A), ...code('low', B)), fixes: { [B]: [{ path: STORED, lines: 1 }] }, says: /^Run \/code-review at xhigh: a stored-data path changed/ },
    { situation: '40 lines of fixes to a small change, rechecked', body: record(...code('high', A), ...code('low', B)), fixes: { [B]: [{ path: PRODUCT, lines: 40 }] } },
    { situation: '41 lines of fixes to a small change, rechecked', body: record(...code('high', A), ...code('low', B)), fixes: { [B]: [{ path: PRODUCT, lines: 41 }] }, says: /^Run \/code-review at high: 41 lines changed .* more than the 40/ },
    { situation: 'a quarter of a large change, rechecked', body: record(...code('high', A), ...code('low', B)), size: 1000, fixes: { [B]: [{ path: PRODUCT, lines: 250 }] } },
    { situation: 'over a quarter of a large change, in two parts', body: record(...code('high', A), ...code('low', C)), size: 1000, fixes: { [B]: [{ path: PRODUCT, lines: 200 }], [C]: [{ path: PRODUCT, lines: 51 }] }, says: /251 lines changed .* more than the 250/ },
    { situation: 'a full review after the large fixes', body: record(...code('high', A), ...code('high', B)), fixes: { [B]: [{ path: PRODUCT, lines: 500 }] } },
    { situation: 'the reviewed commit no longer in the branch', body: record(...code('high', GONE)), says: /the commit the code review read, ddddddd, is not one of/ },
    { situation: 'a review given up and started again after a fix', body: record(`review-start code-review high:${A}`, ...code('high', B)), fixes: { [B]: [small] } },
    { situation: 'a security path changed after the security review', paths: [SECURITY], body: record(...code('high', A), ...security('high', A), ...code('low', B)), fixes: { [B]: [{ path: SECURITY, lines: 1 }] }, says: /^Run \/security-review at high: a security path changed/ },
    { situation: 'a security path changed, and reviewed again', paths: [SECURITY], body: record(...code('high', A), ...security('high', A), ...code('low', B), ...security('high', B)), fixes: { [B]: [{ path: SECURITY, lines: 1 }] } },
    { situation: 'other product code changed after the security review', paths: [SECURITY], body: record(...code('high', A), ...security('high', A), ...code('low', B)), fixes: { [B]: [small] } },
  ]);
});

describe('Only the nightly dependency update may lack a record', () => {
  const app = { login: 'cockpit-dependency-fixes[bot]', type: 'Bot' };
  const files = ['package.json', 'apps/api/package.json', 'pnpm-lock.yaml'];
  it('passes for its App with package files only, and says there was no review', () => {
    const { passed, lines } = judge({ paths: files, author: app, body: 'Security fixes' });
    assert.equal(passed, true);
    assert.match(lines.join('\n'), /No local review/);
  });
  cases([
    { situation: 'its App, and another file changed', paths: [...files, PRODUCT], author: app, body: '', says: /Run \/code-review/ },
    { situation: 'its App, and a file whose name only ends the same', paths: ['apps/api/src/notpackage.json'], author: app, body: '', says: /Run \/code-review/ },
    { situation: 'the same files from somebody else', paths: files, body: '', says: /Run \/code-review/ },
    { situation: 'a person whose login copies the name', paths: files, author: { login: 'cockpit-dependency-fixes', type: 'User' }, body: '', says: /Run \/code-review/ },
    { situation: 'Dependabot', paths: files, author: { login: 'dependabot[bot]', type: 'Bot' }, body: '', says: /Run \/code-review/ },
  ]);
});

describe('What counts as changed since a review, read from git', () => {
  let dir;
  const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    git(['add', '-A']);
    git(['commit', '-qm', path]);
    return git(['rev-parse', 'HEAD']).trim();
  };
  const lines = (from, to, word = 'line') => Array.from({ length: to - from + 1 }, (_, i) => `${word} ${from + i}\n`).join('');
  const history = () => branchHistory({ git, base: 'main', head: 'topic' });
  let start;
  let reviewed;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'review-check-'));
    git(['init', '-q', '-b', 'main']);
    for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git(['config', key, value]);
    start = commit('shared.txt', lines(1, 10));
    git(['switch', '-qc', 'topic']);
    reviewed = commit('a b.txt', lines(1, 4));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('knows the pull request’s own commits, never one of main’s', () => {
    assert.equal(history().has(reviewed), true);
    assert.equal(history().has(start), false);
    assert.equal(history().size(reviewed), 4);
    assert.deepEqual(history().changes(reviewed), []);
  });

  it('counts nothing for main merged in without a conflict', () => {
    git(['switch', '-q', 'main']);
    commit('other.txt', lines(1, 50));
    git(['switch', '-q', 'topic']);
    git(['merge', '-q', '--no-edit', 'main']);
    assert.deepEqual(history().changes(reviewed), []);
    assert.equal(history().size(reviewed), 4);
  });

  it('counts a later commit’s lines, and up to a commit in between only', () => {
    const first = commit('a b.txt', `${lines(1, 3)}changed\n`);
    commit('new.txt', lines(1, 3));
    assert.deepEqual(history().changes(reviewed, first), [{ path: 'a b.txt', lines: 2 }]);
    assert.deepEqual(history().changes(reviewed).map(({ path, lines: count }) => `${path} ${count}`).sort(), ['a b.txt 2', 'new.txt 3']);
  });

  it('counts what was written by hand to resolve a conflict', () => {
    const own = commit('shared.txt', `${lines(1, 9)}ours\n`);
    git(['switch', '-q', 'main']);
    commit('shared.txt', `${lines(1, 9)}theirs\n`);
    git(['switch', '-q', 'topic']);
    assert.throws(() => git(['merge', '-q', '--no-edit', 'main']));
    commit('shared.txt', `${lines(1, 9)}both\n`);
    const changes = history().changes(own);
    assert.deepEqual(changes.map(({ path }) => path), ['shared.txt']);
    assert.ok(changes[0].lines > 0);
  });

  it('counts a change slipped into a merge that had no conflict', () => {
    const own = git(['rev-parse', 'topic']).trim();
    git(['switch', '-q', 'main']);
    commit('third.txt', 'x\n');
    git(['switch', '-q', 'topic']);
    git(['merge', '-q', '--no-commit', '--no-ff', 'main']);
    commit('new.txt', `${lines(1, 3)}slipped in\n`);
    assert.deepEqual(history().changes(own), [{ path: 'new.txt', lines: 1 }]);
  });

  it('names a binary file, which has no lines', () => {
    const own = git(['rev-parse', 'topic']).trim();
    commit('image.bin', Buffer.from([0, 1, 2, 0]));
    assert.deepEqual(history().changes(own), [{ path: 'image.bin', lines: 0 }]);
  });

  it('refuses a merge of three branches, which git compares with nothing', () => {
    for (const name of ['one', 'two']) {
      git(['switch', '-qc', name, 'topic']);
      commit(`${name}.txt`, 'x\n');
    }
    git(['switch', '-q', 'topic']);
    commit('zero.txt', 'x\n');
    git(['merge', '-q', '--no-edit', 'one', 'two']);
    assert.throws(history, /more than two branches/);
  });
});

describe('The check cannot be weakened by the pull request it judges', () => {
  const workflow = readFileSync(join(root, '.github/workflows/reviews.yml'), 'utf8');
  const settings = workflow.split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join('\n');

  it('runs main’s copy, on every push and every edited description', () => {
    assert.match(settings, /^on:\n  pull_request_target:\n    types: \[opened, reopened, synchronize, edited\]\n    branches: \[main\]$/m);
    assert.doesNotMatch(settings, /pull_request:/);
  });
  it('checks out main and nothing else', () => {
    assert.deepEqual(settings.match(/uses: .*/g), ['uses: actions/checkout@v4']);
    assert.deepEqual(settings.match(/ref: .*/g), ['ref: main']);
    assert.doesNotMatch(settings, /git (checkout|switch|merge|worktree|reset|restore)/);
  });
  it('only reads, and names no secret', () => {
    assert.match(settings, /^permissions: \{\}$/m);
    assert.deepEqual(settings.match(/^\s+[a-z-]+: (read|write)$/gm).map((line) => line.trim()), ['contents: read', 'pull-requests: read']);
    assert.doesNotMatch(settings, /secrets/);
  });
  it('always reports, under the name the merge waits for', () => {
    assert.match(settings, /^    name: Reviews$/m);
    assert.doesNotMatch(settings, /^\s*(- )?if:|continue-on-error/m);
  });
  it('writes nothing from the pull request into a command', () => {
    assert.doesNotMatch(settings.slice(settings.indexOf('run: |')), /\$\{\{/);
  });
});

describe('Every file the check loads is a security path', () => {
  it('so a change that weakens one gets a security review', () => {
    const seen = new Set();
    const load = (path) => {
      if (seen.has(path)) return;
      seen.add(path);
      for (const [, name] of readFileSync(join(root, path), 'utf8').matchAll(/^import .* from '(\.[^']+)';$/gm)) load(posix.join(posix.dirname(path), name));
    };
    load('scripts/review-check.mjs');
    assert.ok(seen.size > 3);
    assert.deepEqual([...seen].filter((path) => !isSecurityPath(path)), []);
  });
});

describe('A pull request that cannot be read fails, with the cause', () => {
  it('fails where GitHub cannot be asked', () => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH' && !key.startsWith('GITHUB_')));
    const result = spawnSync(process.execPath, [join(root, 'scripts/review-check.mjs'), '1'], { env: { ...env, PATH: '' }, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /Could not read the pull request, so nothing says it was reviewed: .*gh/);
  });
});
