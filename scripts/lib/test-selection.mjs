//
// What the re-check before a merge runs of each package's tests
// (scripts/lib/merge-recheck.mjs): every test (`full`), or only what depends on
// what `main` gained (`changed`, via Vitest's own `--changed <ref>`). CI's Test
// job selects nothing (scripts/lib/test-shards.mjs), so nothing here decides
// what a pull request is checked by.
//
// Vitest's `--changed` walks the import graph; this only decides which packages
// get to use it. A change that graph cannot be trusted to attribute runs `full`:
//
// - **Anything outside every package's own directory** (the lockfile, the root
//   package.json, a workflow, a root config) runs every package. Read off
//   `packages` rather than a list of paths, so a new kind of root file is
//   covered the day it is added.
// - **A tsconfig anywhere** runs every package, since it can `extends` another
//   package's.
// - **A file a package's tests run on or against** runs that package: the files
//   `RUNS_ITS_PACKAGE` names, none of which a test file imports.
// - **`tests/e2e/`** runs nothing here: no Vitest package runs against it, and
//   its own tier selects itself (scripts/lib/e2e-selection.mjs).
// - **A path `isNonProduct` names** (`docs/`, `.claude/`, a root `*.md`) runs
//   nothing here.
//
// Pure: no git, no filesystem, no process.env, so the decision is asserted by
// `node --test` without a checkout or a workspace.
//

import { basename } from 'node:path';

import { isNonProduct } from './what-changed.mjs';

/** E2E specs and their support code. Shared with the E2E selection rather than duplicated, so the two cannot drift into disagreeing about the same path. */
export const SPECS = 'tests/e2e/';

/** A changed path no package's own directory covers - the lockfile, the root package.json, a workflow, and anything else at that altitude. */
function isOutsidePackages(path, packages) {
  return !packages.some((pkg) => path === pkg.dir || path.startsWith(`${pkg.dir}/`));
}

/** A tsconfig anywhere - it can `extends` another package's, so its reach is never provably local. */
export function isTsconfig(path) {
  return /^tsconfig.*\.json$/.test(basename(path));
}

/** The files under a package's own folder that its whole suite runs on or against: its Vitest configs, its dependencies, its bindings as deployed and as a test sees them, its schema, its global setup and its stand-in for Cloudflare. */
const RUNS_ITS_PACKAGE = /^(?:vitest\.[\w.]+\.ts|package\.json|wrangler\.jsonc|migrations\/.+|tests\/node\/.+|tests\/bindings\.ts|(?:.+\/)?global-setup\.ts)$/;

/**
 * Which packages run in full and which run only what changed: each of
 * `packages` (`{ name, dir }[]`, what scripts/lib/workspace.mjs's
 * testablePackages discovers) with its `mode`.
 */
export function planTestRun({ changedFiles, packages }) {
  if (!packages) throw new Error('planTestRun needs the workspace package list (scripts/lib/workspace.mjs).');
  const productFiles = changedFiles.filter((path) => !isNonProduct(path));
  const all = productFiles.some((path) => isTsconfig(path) || (!path.startsWith(SPECS) && isOutsidePackages(path, packages)));
  const runs = (path, dir) => path.startsWith(`${dir}/`) && RUNS_ITS_PACKAGE.test(path.slice(dir.length + 1));
  return { packages: packages.map((pkg) => ({ ...pkg, mode: all || productFiles.some((path) => runs(path, pkg.dir)) ? 'full' : 'changed' })) };
}
