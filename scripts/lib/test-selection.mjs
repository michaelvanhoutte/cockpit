//
// What the browser-test selection scripts (scripts/lib/e2e-selection.mjs,
// scripts/lib/e2e-record.mjs) share about a changed path: where the specs live
// and what counts as a tsconfig. Nothing here decides which tests run.
//
// Pure: no git, no filesystem, no process.env, so it is asserted by `node --test`
// without a checkout or a workspace.
//

import { basename } from 'node:path';

/** E2E specs and their support code. Shared with the E2E selection rather than duplicated, so the two cannot drift into disagreeing about the same path. */
export const SPECS = 'tests/e2e/';

/** A tsconfig anywhere - it can `extends` another package's, so its reach is never provably local. */
export function isTsconfig(path) {
  return /^tsconfig.*\.json$/.test(basename(path));
}
