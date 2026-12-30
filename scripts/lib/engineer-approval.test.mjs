import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { changedFiles, decide, ENVIRONMENT, verdict } from './engineer-approval.mjs';
import { isApprovalPath, isSecurityPath } from './what-changed.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const AUTH = 'apps/api/src/auth/session.ts';
const PRODUCT = 'apps/web/src/app.ts';
const MIGRATION = 'apps/api/migrations/0099_new.sql';

const change = (path, content = 'new', modes = '100644 100644') => ({ path, modes, key: `${path} ${content}` });
const judge = ({ changes, draft = false, earlier = [], files = {} }) =>
  decide({ draft, changes, read: (path) => files[path] ?? { before: 'old', after: 'new' }, register: () => '', earlier: () => earlier });

describe('Only a listed path asks for the engineer', () => {
  const asks = [
    MIGRATION,
    'apps/api/src/accounts/changes.ts',
    'apps/api/src/accounts/rebuild.ts',
    'apps/api/src/accounts/retire-agents.ts',
    'apps/api/src/accounts/restore.ts',
    'apps/api/src/accounts/register.ts',
    'apps/api/src/mcp/oauth.ts',
    'apps/api/src/mcp/grant.ts',
    'apps/harness-monitor/migrations/0099_new.sql',
    'scripts/lib/deployable.mjs',
    AUTH,
    'apps/web/src/session/forget.ts',
    '.github/workflows/ci.yml',
    '.github/branch-protection.json',
    'CLAUDE.md',
    'REVIEW.md',
    '.claude/skills/testing/SKILL.md',
    'scripts/lib/what-changed.mjs',
    'scripts/merge-recheck.mjs',
    'apps/api/tests/integration/accounts/separate-accounts.test.ts',
    'scripts/lib/engineer-approval.test.mjs',
  ];
  const passes = [PRODUCT, 'docs/deployment.md', 'readme.md', 'apps/web/tests/unit/app.test.ts', 'apps/api/tests/integration/accounts/aged-store.test.ts', 'apps/api/tests/unit/accounts/backup.test.ts', 'apps/api/tests/unit/accounts/restore.test.ts'];
  for (const path of asks) it(`${path}: asks`, () => assert.equal(judge({ changes: [change(PRODUCT), change(path)] }).answer, 'ask'));
  for (const path of passes) it(`${path}: does not ask`, () => assert.equal(judge({ changes: [change(path)] }).answer, 'none'));

  it('names the listed files only', () => {
    assert.deepEqual(judge({ changes: [change(PRODUCT), change(AUTH)] }).lines.slice(1), [AUTH]);
  });
  it('a listed file deleted asks', () => {
    assert.equal(judge({ changes: [change(MIGRATION, 'gone', '100644 000000')] }).answer, 'ask');
  });
  it('a new migration that only adds does not ask, unless it is not a plain file', () => {
    const files = { [MIGRATION]: { before: null, after: 'CREATE TABLE `n` (`id` text);' } };
    assert.equal(judge({ files, changes: [change(MIGRATION, 'new', '000000 100644')] }).answer, 'none');
    assert.equal(judge({ files, changes: [change(MIGRATION, 'new', '000000 120000')] }).answer, 'ask');
  });
  it('asks where no files could be read', () => {
    assert.equal(judge({ changes: [] }).answer, 'ask');
  });
  it('every file and folder on the list exists, so a renamed one is noticed', () => {
    const list = /const APPROVAL_PATHS = \[(.*?)\n\];/s.exec(readFileSync(join(root, 'scripts/lib/what-changed.mjs'), 'utf8'))[1];
    const paths = [...list.matchAll(/^ {2}'(.+)',$/gm)].map(([, path]) => path);
    assert.ok(paths.length > 20);
    assert.deepEqual(paths.filter((path) => !existsSync(join(root, path))), []);
  });
});

describe('An approval holds until a listed file changes again', () => {
  const approved = (...changes) => ({ sha: 'a'.repeat(40), changes: () => changes });
  const cases = [
    { situation: 'the same listed file, and other files pushed since', changes: [change(AUTH), change(PRODUCT, 'newer')], earlier: [approved(change(AUTH), change(PRODUCT))], answer: 'covered' },
    { situation: 'a listed file changed since', changes: [change(AUTH, 'newer')], earlier: [approved(change(AUTH))], answer: 'ask' },
    { situation: 'one more listed file since', changes: [change(AUTH), change('CLAUDE.md')], earlier: [approved(change(AUTH))], answer: 'ask' },
    { situation: 'the listed file put back as approved before', changes: [change(AUTH)], earlier: [approved(change(AUTH, 'newer')), approved(change(AUTH))], answer: 'covered' },
    { situation: 'two approvals that each hold half', changes: [change(AUTH), change('CLAUDE.md')], earlier: [approved(change(AUTH)), approved(change('CLAUDE.md'))], answer: 'ask' },
    { situation: 'an approved commit that cannot be read', changes: [change(AUTH)], earlier: [approved()], answer: 'ask' },
    { situation: 'a draft', draft: true, changes: [change(AUTH)], earlier: [], answer: 'draft' },
    { situation: 'a draft without a listed path', draft: true, changes: [change(PRODUCT)], earlier: [], answer: 'none' },
  ];
  for (const { situation, answer, ...input } of cases) it(`${situation}: ${answer}`, () => assert.equal(judge(input).answer, answer));
});

describe('The check never passes by being skipped', () => {
  const yes = [{ state: 'approved', environments: [{ name: ENVIRONMENT }] }];
  const cases = [
    { situation: 'no listed path', answer: 'none', asked: 'skipped', passed: true },
    { situation: 'approved', answer: 'ask', asked: 'success', reviews: yes, passed: true },
    { situation: 'approved earlier, listed files unchanged', answer: 'covered', asked: 'skipped', passed: true },
    { situation: 'rejected or timed out', answer: 'ask', asked: 'failure', says: /Not approved/ },
    { situation: 'cancelled', answer: 'ask', asked: 'cancelled', says: /Not approved/ },
    { situation: 'the request skipped', answer: 'ask', asked: 'skipped', reviews: yes, says: /Not approved/ },
    { situation: 'an environment without a reviewer', answer: 'ask', asked: 'success', reviews: [], says: /Nobody was asked/ },
    { situation: 'an approval of another environment', answer: 'ask', asked: 'success', reviews: [{ state: 'approved', environments: [{ name: 'production' }] }], says: /Nobody was asked/ },
    { situation: 'a review that said no', answer: 'ask', asked: 'success', reviews: [{ ...yes[0], state: 'rejected' }], says: /Nobody was asked/ },
    { situation: 'a draft with a listed path', answer: 'draft', asked: 'skipped', says: /ready for review/ },
    { situation: 'the first job failed', decided: 'failure', answer: '', asked: 'skipped', says: /not worked out/ },
    { situation: 'the first job gave no answer', answer: '', asked: 'skipped', says: /not known/ },
  ];
  for (const { situation, passed = false, says, decided = 'success', reviews = [], ...input } of cases) {
    it(`${situation}: ${passed ? 'passes' : 'fails'}`, () => {
      const outcome = verdict({ decided, reviews: () => reviews, ...input });
      assert.equal(outcome.passed, passed);
      if (says) assert.match(outcome.line, says);
    });
  }

  it('asks, or fails, where GitHub cannot be asked', () => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH' && !key.startsWith('GITHUB_')));
    const run = (...words) => spawnSync(process.execPath, [join(root, 'scripts/engineer-approval.mjs'), ...words], { env: { ...env, PATH: '', DECIDED: 'success', ANSWER: 'ask', ASKED: 'success', GITHUB_RUN_ID: '1' }, encoding: 'utf8' });
    const decided = run('decide', '1');
    assert.match(decided.stdout, /could not be read.*\nAnswer: ask/);
    const judged = run('verdict');
    assert.equal(judged.status, 1);
    assert.match(judged.stdout, /Could not read whether the engineer approved/);
  });
});

describe('What the engineer is asked about, read from git', () => {
  let dir;
  const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    git(['add', '-A']);
    git(['commit', '-qm', path]);
    return git(['rev-parse', 'HEAD']).trim();
  };
  const at = (head) => changedFiles({ git, base: 'main', head });
  const keyOf = (head, path) => at(head).find((file) => file.path === path)?.key;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'engineer-approval-'));
    git(['init', '-q', '-b', 'main']);
    for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git(['config', key, value]);
    commit(AUTH, 'one\n');
    commit('CLAUDE.md', 'one\n');
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps an approval through other pushes and through main merged in, and loses it when main changed the same file', () => {
    git(['switch', '-qc', 'topic']);
    const approved = commit(AUTH, 'two\n');
    assert.deepEqual(at(approved).map(({ path, modes }) => ({ path, modes })), [{ path: AUTH, modes: '100644 100644' }]);
    const asked = keyOf(approved, AUTH);
    git(['switch', '-q', 'main']);
    commit('CLAUDE.md', 'two\n');
    git(['switch', '-q', 'topic']);
    git(['merge', '-q', '--no-edit', 'main']);
    assert.equal(keyOf(commit('a b.txt', 'x\n'), AUTH), asked);
    git(['switch', '-q', 'main']);
    commit(AUTH, 'main’s own\n');
    git(['switch', '-q', 'topic']);
    git(['merge', '-q', '--no-edit', '-X', 'ours', 'main']);
    assert.notEqual(keyOf('HEAD', AUTH), asked);
  });

  it('sees a listed file renamed away as deleted', () => {
    git(['switch', '-qc', 'renamed', 'main']);
    git(['mv', 'CLAUDE.md', 'notes.md']);
    git(['commit', '-qm', 'rename']);
    assert.deepEqual(at('renamed').map(({ path, modes }) => `${path} ${modes}`), ['CLAUDE.md 100644 000000', 'notes.md 000000 100644']);
  });
});

describe('The approval cannot be weakened by the pull request it judges', () => {
  const workflow = readFileSync(join(root, '.github/workflows/engineer-approval.yml'), 'utf8');
  const settings = workflow.split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join('\n');

  it('runs main’s copy, on every push and when it becomes ready, never on an edited description', () => {
    assert.match(settings, /^on:\n  pull_request_target:\n    types: \[opened, reopened, synchronize, ready_for_review\]\n    branches: \[main\]$/m);
    assert.doesNotMatch(settings, /pull_request:/);
  });
  it('checks out main and nothing else', () => {
    assert.deepEqual(settings.match(/uses: .*/g), ['uses: actions/checkout@v4', 'uses: actions/checkout@v4']);
    assert.deepEqual(settings.match(/ref: .*/g), ['ref: main', 'ref: main']);
    assert.doesNotMatch(settings, /git (checkout|switch|merge|worktree|reset|restore)/);
  });
  it('only reads, and names no secret', () => {
    assert.match(settings, /^permissions: \{\}$/m);
    assert.doesNotMatch(settings, /: write|write-all|secrets/);
  });
  it('writes nothing from the pull request into a command', () => {
    for (const [, command] of settings.matchAll(/run: (.*(?:\n {10}.*)*)/g)) assert.doesNotMatch(command, /\$\{\{/);
  });
  it('waits in the environment, and always reports under the name the merge waits for', () => {
    assert.match(settings, /name: Ask the engineer\n    needs: decide\n    if: needs\.decide\.outputs\.answer == 'ask'\n[^]*environment:\n      name: engineer-approval\n/);
    assert.match(settings, /name: Engineer approval\n    needs: \[decide, ask\]\n    if: always\(\)\n/);
    assert.doesNotMatch(settings, /continue-on-error/);
  });
  it('is one of the two workflows GitHub is told to allow on this trigger', () => {
    const policy = JSON.parse(readFileSync(join(root, '.github/actions-policy.json'), 'utf8'));
    assert.deepEqual(policy.conditions.workflow_path.include, ['.github/workflows/reviews.yml', '.github/workflows/engineer-approval.yml']);
  });
  it('loads only files that need a security review and an approval themselves', () => {
    const seen = new Set();
    const load = (path) => {
      if (seen.has(path)) return;
      seen.add(path);
      for (const [, name] of readFileSync(join(root, path), 'utf8').matchAll(/^import .* from '(\.[^']+)';$/gm)) load(posix.join(posix.dirname(path), name));
    };
    load('scripts/engineer-approval.mjs');
    load('scripts/review-check.mjs');
    assert.ok(seen.size > 5);
    assert.deepEqual([...seen].filter((path) => !isSecurityPath(path) || !isApprovalPath(path)), []);
  });
});
