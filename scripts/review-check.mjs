#!/usr/bin/env node
//
// The I/O around scripts/lib/review-check.mjs, which holds every decision: the
// `Reviews` check of .github/workflows/reviews.yml.
//
// Usage: node scripts/review-check.mjs <pull request number>
//
// It reads the description as it is now, and judges the commit in `HEAD_SHA`,
// or the pull request's last one without it. Both that commit and `origin/main`
// have to be fetched. On a runner this file and the rules are `main`'s, and the
// pull request is only diffed. Exit 0: the reviews are there. Exit 1: one is
// missing, or something could not be read, with the cause printed.
//

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readPull } from './lib/gh.mjs';
import { branchHistory, judgeReviews } from './lib/review-check.mjs';
import { pathsFromDiff, printable } from './lib/what-changed.mjs';
import { testablePackages } from './lib/workspace.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// The branch by its full name: a tag called `origin/main` would win over the short one.
const BASE = 'refs/remotes/origin/main';

const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const readManifest = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));

/** The workspace's packages, from the files git tracks, so the check needs no install. */
function packages() {
  const dirs = pathsFromDiff(git(['ls-files', '-z', '--', '*/package.json'])).map((path) => join(root, dirname(path)));
  return testablePackages(dirs.map((path) => ({ path, name: readManifest(path).name })), readManifest, root);
}

function judge(number) {
  const pull = readPull(number, root);
  const head = process.env.HEAD_SHA || pull.head.sha;
  return judgeReviews({
    paths: pathsFromDiff(git(['diff', '--name-only', '-z', '--no-renames', `${BASE}...${head}`, '--'])),
    packages: packages(),
    body: pull.body,
    author: pull.user,
    history: branchHistory({ git, base: BASE, head }),
  });
}

const [number, ...rest] = process.argv.slice(2);
if (!/^\d+$/.test(number ?? '') || rest.length > 0) {
  console.error('Usage: node scripts/review-check.mjs <pull request number>');
  process.exit(1);
}

let verdict;
try {
  verdict = judge(number);
} catch (error) {
  verdict = { passed: false, lines: [`Could not read the pull request, so nothing says it was reviewed: ${String(error?.stderr || error?.message || error).replace(/\s+/g, ' ').trim()}`] };
}

const lines = verdict.lines.map(printable);
for (const line of lines) console.log(process.env.GITHUB_ACTIONS ? `::${verdict.passed ? 'notice' : 'error'} title=Reviews::${line}` : line);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${verdict.passed ? 'Reviewed' : 'A review is missing'}\n\n${lines.map((line) => `- ${line}\n`).join('')}`);
process.exitCode = verdict.passed ? 0 : 1;
