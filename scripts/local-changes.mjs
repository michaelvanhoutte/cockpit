#!/usr/bin/env node
//
// What Review findings' table calls the change on this branch - the classifier
// scripts/lib/what-changed.mjs already answers for a CI diff
// (`scripts/what-changed.mjs`), asked instead of a working tree, so a session
// reads its answer rather than judging it by eye ("Scale a session's own checks
// to what the change touches, as CI already does", issue 372; "Review a change
// as much as what it touches needs, and recheck only what a fix changed", issue
// 423) - and, under it, the test files to run for the change, by name
// (scripts/lib/local-tests.mjs; "Tests: local runs take longer than CI because
// every change must run the full suites: run only the tests being changed",
// issue 2342).
//
// Usage: node scripts/local-changes.mjs
//
// `git diff --merge-base <against>`, with no second ref, diffs the
// merge-base against the working tree in one call - committed and staged or
// unstaged changes all count, because the question is what this push is
// about to be, not what has already landed. The same fallback
// scripts/lib/writing-rules.test.mjs uses for the same reason: `origin/main`
// where a fetch has kept it current, `main` where only the local branch
// exists.
//
// `git diff` alone never lists a file nothing has `git add`ed yet, so
// `git ls-files --others --exclude-standard` runs beside it - a new file a
// session just wrote and has not staged is exactly the case the safe
// direction below exists for.
//
// Anything this cannot read - no `main` to diff against, `pnpm -r list`
// failing - answers 'product changed (security, stored data)', the direction
// that costs a review rather than a merge, the same as every failure
// classify() (scripts/lib/what-changed.mjs) already answers that way, and says
// the tests could not be named.
//

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { testsToRun } from './lib/local-tests.mjs';
import { localChangeAnswer, pathsFromDiff, printable } from './lib/what-changed.mjs';
import { testablePackages } from './lib/workspace.mjs';
import { pnpmWorkspaceList } from './lib/processes.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Files in the working tree `git add` has never seen - `null` where the query itself failed. */
function untrackedPaths() {
  const result = spawnSync('git', ['ls-files', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' });
  return result.status === 0 ? pathsFromDiff(result.stdout) : null;
}

/** Every path this branch has touched, committed or not - `null` where the untracked list could not be read, or neither `origin/main` nor `main` could be diffed against. */
function changedPaths() {
  const untracked = untrackedPaths();
  if (untracked === null) return null;
  for (const against of ['origin/main', 'main']) {
    const result = spawnSync('git', ['diff', '--name-only', '-z', '--no-renames', '--merge-base', against], { cwd: root, encoding: 'utf8' });
    if (result.status === 0) return [...new Set([...pathsFromDiff(result.stdout), ...untracked])];
  }
  return null;
}

/** Every file that exists now, tracked or not - a tracked file deleted in the working tree is still in the index, so each is checked. */
function existingFiles() {
  const result = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error('git ls-files failed');
  return pathsFromDiff(result.stdout).filter((path) => existsSync(join(root, path)));
}

/** The workspace's own packages, for localChangeAnswer to call only where it actually needs them - rethrown after explaining itself, since localChangeAnswer's own catch has nothing to print. */
function packages() {
  try {
    return testablePackages(pnpmWorkspaceList(root), (pkgPath) => JSON.parse(readFileSync(join(pkgPath, 'package.json'), 'utf8')), root);
  } catch (error) {
    console.error(printable(`Could not read the workspace: ${error.message}. So this answers 'product changed (security, stored data)'.`));
    throw error;
  }
}

const paths = changedPaths();
if (paths === null) {
  console.error(printable("Could not diff against origin/main or main. So this answers 'product changed (security, stored data)'."));
  console.log('product changed (security, stored data)');
  console.log('Could not read the changed files, so the tests to run are not named.');
} else {
  console.log(localChangeAnswer(paths, packages));
  try {
    for (const line of testsToRun({ paths, files: existingFiles, packages })) console.log(printable(line));
  } catch (error) {
    console.log(printable(`Could not name the tests to run: ${error.message}`));
  }
}
