//
// What the browser tier holds, read from what the runner will run
// (`playwright test --list`), not from the source: a test whose cases come from
// a table is one `test()` call in the file and two tests in the run
// (`tests/e2e/triage.test.ts`).
//
// Pure, so all of it is tested by `node --test` with no browser and no stack;
// scripts/e2e-basic-tests.mjs is the listing and the printing around it.
//

/**
 * Every test the runner will run, once each.
 *
 * **Once each, and that is the whole reason this is not a `length`.** Every
 * spec runs under both projects (`playwright.config.ts`), and the listing
 * reports each project's copy as a separate entry with an id of its own - so
 * the obvious count is double, and a test that runs on one project only
 * (`test.skip(!isMobile, …)`) is still listed twice and still counts once.
 *
 * `area` is the outer `describe` that names the product area, or `null` for a
 * test with no `describe` around it at all.
 *
 * @param {{ suites?: unknown[] }} listing `playwright test --list --reporter=json`, parsed
 * @returns {{ area: string | null, where: string, walk: string }[]}
 */
export function walksIn(listing) {
  const found = new Map();
  for (const file of listing.suites ?? []) {
    const path = file.file ?? file.title ?? '';
    // Setup files are listed too, with no `describe` to place them under; only a `*.test.ts` holds tests.
    if (!path.endsWith('.test.ts')) continue;
    // The file's own specs, which are the ones written under no `describe` at
    // all - taken without recursing, because everything deeper belongs to an
    // outer `describe` and is read below with the area that names it.
    for (const spec of ownSpecs(file, [])) keep(found, path, null, spec);
    for (const outer of file.suites ?? []) {
      for (const spec of specsUnder(outer, [outer.title])) keep(found, path, outer.title, spec);
    }
  }
  return [...found.values()];
}

/** One suite's own specs, each carrying the titles of the blocks it sits in. */
function ownSpecs(suite, titles) {
  return (suite.specs ?? []).map((spec) => ({
    titles: [...titles, spec.title],
    line: spec.line,
    column: spec.column,
  }));
}

/** Every spec below one suite, however deeply nested. */
function specsUnder(suite, titles) {
  const found = ownSpecs(suite, titles);
  for (const child of suite.suites ?? []) found.push(...specsUnder(child, [...titles, child.title]));
  return found;
}

/**
 * One test, keyed by where it is written and what it is called - which is what
 * makes the two projects' copies of it one test, and the two rows of a table
 * written on one line two.
 */
function keep(found, path, area, spec) {
  const walk = spec.titles.join(' › ');
  found.set(`${path}:${spec.line}:${spec.column}:${walk}`, { area, where: path, walk });
}

/** Where the areas and their basic tests are written, named in every failure so the answer is never a hunt. */
export const THE_REGISTRY = 'tools/test-explorer/concepts.json';

/** The basic browser test as the listing names it: where it is written and its titles, `file › Area › … › title`. */
export const basicTestOf = (walk) => `${walk.where} › ${walk.walk}`;

/**
 * Each area with browser tests names one basic test in the registry, which a
 * pull request's round runs when the change does not touch the area.
 *
 * Ways to fail: a test sits under no area or one the registry does not hold; an
 * area with tests names no basic test, or one the listing does not hold, or one
 * that sits under another area; an area names a basic test and has no browser
 * test left.
 *
 * @param {{ area: string | null, where: string, walk: string }[]} walks `walksIn`
 * @param {Record<string, string | undefined>} basics area key to its `basicBrowserTest`
 * @param {string[]} areas every area key the registry holds
 * @returns {string[]} what to fix, empty where all of it holds
 */
export function reviewBasicTests(walks, basics, areas) {
  const problems = [];
  for (const walk of walks) {
    if (walk.area === null) problems.push(`${walk.where} › ${walk.walk} is under no describe at all. Put it under the describe of its product area in ${THE_REGISTRY}.`);
    else if (!areas.includes(walk.area)) problems.push(`${walk.where} › ${walk.walk} is under "${walk.area}", which is not an area in ${THE_REGISTRY}.`);
  }

  const withTests = [...new Set(walks.map((walk) => walk.area).filter((area) => area !== null && areas.includes(area)))].sort();
  for (const area of withTests) {
    const name = basics[area];
    if (typeof name !== 'string' || name === '') {
      problems.push(`${area} has browser tests and names no basicBrowserTest in ${THE_REGISTRY}. Name the one that is its plain, everyday use and runs on a desktop.`);
      continue;
    }
    const found = walks.find((walk) => basicTestOf(walk) === name);
    if (!found) problems.push(`${area} names "${name}" as its basicBrowserTest in ${THE_REGISTRY}, and no browser test is called that. A renamed basic test is renamed there too.`);
    else if (found.area !== area) problems.push(`${area} names "${name}" as its basicBrowserTest in ${THE_REGISTRY}, which is written under ${found.area === null ? 'no area' : found.area}.`);
  }

  for (const area of Object.keys(basics).sort()) {
    if (typeof basics[area] === 'string' && basics[area] !== '' && !withTests.includes(area)) {
      problems.push(`${area} names a basicBrowserTest in ${THE_REGISTRY} and no browser test is under it any more. Take the entry out.`);
    }
  }
  return problems;
}
