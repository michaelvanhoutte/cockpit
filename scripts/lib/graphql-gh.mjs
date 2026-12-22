//
// Which `gh` commands go through GraphQL, which a cloud session refuses
// ("Run every GitHub call over REST", issue 2056): the issue, pull request and
// label subcommands, and the graphql endpoint. Every document and script reaches
// GitHub over `gh api repos/…` instead; scripts/lib/pull-request-github.mjs is the
// one place GraphQL is written, as the fallback for what REST has no route for.
//

import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';

/** Typed as a shell command. */
const SHELL = /\bgh\s+(?:issue|pr|label)\s+[a-z]|\bgh\s+api\s+graphql\b/g;

/** Passed as quoted arguments, to a function named gh or after a quoted 'gh', as a list or one by one. */
const ARGUMENTS = /\bgh['"`]?\s*[(,]\s*\[?\s*(['"`])(?:(?:issue|pr|label)\1\s*,|api\1\s*,\s*(['"`])graphql\2)/g;

/** The 1-based line numbers of `source` where such a command starts. */
export function graphqlCommandLines(source) {
  // Over the whole text, since an argument list may start on the line after `gh`.
  const lines = [SHELL, ARGUMENTS].flatMap((pattern) => [...source.matchAll(pattern)].map((match) => source.slice(0, match.index).split('\n').length));
  return [...new Set(lines)].sort((a, b) => a - b);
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
