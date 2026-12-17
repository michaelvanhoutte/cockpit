#!/usr/bin/env node
#!/usr/bin/env node
//
// Holds each product area to its basic browser test, run before the tier itself
// (the `E2E (F3)` job in .github/workflows/ci.yml): asks Playwright what it
// would run and checks it against tools/test-explorer/concepts.json. A pull
// request's round runs an area's basic test where it does not touch the area
// (scripts/lib/e2e-selection.mjs).
//
// Before the suite rather than after, and before the browser is even
// downloaded: finding out in half a minute beats finding out in thirteen.
//
// The checks are in scripts/lib/e2e-listing.mjs and tested there with no
// browser; everything here is running the listing and printing.
//

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { THE_REGISTRY, reviewBasicTests, walksIn } from './lib/e2e-listing.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The areas, and the basic browser test each names, read off the registry. */
function registry() {
  const { concepts } = JSON.parse(readFileSync(join(root, THE_REGISTRY), 'utf8'));
  return { areas: concepts.map((area) => area.key), basics: Object.fromEntries(concepts.map((area) => [area.key, area.basicBrowserTest])) };
}

let listing;
try {
  // `--list` starts no stack and needs no browser: it loads the specs and
  // reports what it would run. stderr is inherited so a spec that fails to
  // load says so here rather than arriving as unparseable output.
  const printed = execFileSync('pnpm', ['exec', 'playwright', 'test', '--list', '--reporter=json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
    shell: process.platform === 'win32',
  });
  listing = JSON.parse(printed);
} catch (failure) {
  console.error(`Could not list the browser tier: ${failure.message}`);
  process.exit(1);
}

const walks = walksIn(listing);
const { areas, basics } = registry();
const problems = reviewBasicTests(walks, basics, areas);
console.log(`${walks.length} tests in the browser tier`);

if (problems.length === 0) process.exit(0);

console.error('');
for (const problem of problems) console.error(problem);
process.exit(1);
