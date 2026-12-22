import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { coveredFiles, graphqlCommandLines, offences } from './graphql-gh.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('No document or script outside the fallback calls a gh subcommand that goes through GraphQL', () => {
  it('names the line of gh issue, gh pr, gh label and gh api graphql', () => {
    const source = ['fine', 'gh issue view 5', 'gh pr list --state all', '  gh label create x', 'gh api graphql -f query=…', 'gh api repos/{owner}/{repo}/issues/5'].join('\n');
    assert.deepEqual(graphqlCommandLines(source), [2, 3, 4, 5]);
  });

  it('names the line of one passed as quoted arguments, as a script writes it', () => {
    const source = [
      "gh('pr', 'view', number, '--json', 'body')",
      "gh('api', `repos/{owner}/{repo}/pulls/${number}`, '--jq', '.body')",
      'gh(["issue", "view", "5"])',
      "spawnSync('gh', ['label', 'create', 'x'])",
      "gh(['api', 'graphql', '-f', 'query=…'])",
      "execFileSync(\n  'gh',\n  ['pr', 'list'],\n)",
      "gh('run', 'download', id)",
    ].join('\n');
    assert.deepEqual(graphqlCommandLines(source), [1, 3, 4, 5, 7]);
  });

  it('leaves REST calls and prose that merely contains the letters alone', () => {
    assert.deepEqual(graphqlCommandLines('gh api repos/{owner}/{repo}/pulls/5\nthe high priority issue\nnpm run ghpr list'), []);
  });

  it('covers CLAUDE.md, the .claude documents and the non-test scripts, and not the fallback module', () => {
    const files = coveredFiles(root);
    assert.ok(files.includes('CLAUDE.md'));
    assert.ok(files.includes('.claude/commands/build.md'));
    assert.ok(files.includes('scripts/pull-request.mjs'));
    assert.ok(!files.includes('scripts/lib/pull-request-github.mjs'));
    assert.ok(!files.some((file) => file.endsWith('.test.mjs')));
  });

  it('finds none in the repository, so a cloud session can follow every instruction', () => {
    assert.deepEqual(offences(root), []);
  });
});
