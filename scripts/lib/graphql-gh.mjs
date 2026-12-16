//
// Which `gh` commands go through GraphQL, which a cloud session refuses
// ("Run every GitHub call over REST", issue 2056): the issue, pull request and
// label subcommands, and the graphql endpoint. Every document and script reaches
// GitHub over `gh api repos/…` instead; scripts/lib/pull-request-github.mjs is the
// one place GraphQL is written, as the fallback for what REST has no route for.
//

import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';

const SUBCOMMAND = /\bgh\s+(?:issue|pr|label)\s+[a-z]|\bgh\s+api\s+graphql\b/;

/** The 1-based line numbers of `source` that name such a command. */
export function graphqlCommandLines(source) {
  return source
    .split('\n')
    .flatMap((line, index) => (SUBCOMMAND.test(line) ? [index + 1] : []));
}

/** Files that may name them: the fallback module, whose GraphQL is the point of it. */
export const ALLOWED = ['scripts/lib/pull-request-github.mjs'];

const walk = (dir, keep) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return ['node_modules', 'worktrees'].includes(entry.name) ? [] : walk(path, keep);
    return keep(path) ? [path] : [];
  });

/** Every file the rule covers, relative to `root` with forward slashes on every platform, as `ALLOWED` is written: CLAUDE.md, Markdown under `.claude/`, and `.mjs` under `scripts/` that is not a test. */
export function coveredFiles(root) {
  const files = [join(root, 'CLAUDE.md'), ...walk(join(root, '.claude'), (p) => p.endsWith('.md')), ...walk(join(root, 'scripts'), (p) => p.endsWith('.mjs') && !p.endsWith('.test.mjs'))];
  return files.map((file) => relative(root, file).split(sep).join(posix.sep)).filter((file) => !ALLOWED.includes(file));
}

/** `file:line` for each offending line across the covered files. */
export function offences(root) {
  return coveredFiles(root).flatMap((file) => graphqlCommandLines(readFileSync(join(root, file), 'utf8')).map((line) => `${file}:${line}`));
}
