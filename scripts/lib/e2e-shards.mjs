//
// Which tests one E2E (F3) shard runs, dealt round-robin across the shards and
// handed to Playwright as a `--test-list` file (scripts/ci-e2e.mjs).
//
// **Round-robin, not Playwright's own `--shard`**, which cuts the tests into
// contiguous blocks in project order: two shards would get every desktop test
// and two every phone one, where a third of the tests skip themselves (a phone
// has no Connections), so the desktop shards would run half as long again.
// Dealing one test to each shard in turn gives every shard the same mix of
// projects and areas. A selected run is dealt over the tests it selects, so it
// is spread as evenly as a full one.
//
// Pure, so tested by `node --test` with no browser.
//

/** What a `--test-list` line splits a test's titles on. */
export const TEST_LIST_DELIMITER = '›';

/**
 * Every test in a `playwright test --list --reporter=json` listing, once per
 * project: `{ project, file, titles }`, one project's tests after another's, as
 * Playwright orders them. Grouped by project because the listing interleaves a
 * spec's projects, and dealing that round-robin would give every desktop test
 * to the odd shards. An untitled `describe` adds no title, as in Playwright's
 * own title path. Setup files are left out, since Playwright runs a project's
 * setup for any test it runs.
 */
export function projectWalksIn(listing) {
  const byProject = new Map();
  const visit = (suite, file, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const { projectName: project } of spec.tests ?? []) {
        if (!byProject.has(project)) byProject.set(project, []);
        byProject.get(project).push({ project, file, titles: [...titles, spec.title] });
      }
    }
    for (const child of suite.suites ?? []) visit(child, file, child.title ? [...titles, child.title] : titles);
  };
  for (const file of listing?.suites ?? []) {
    const path = file.file ?? file.title ?? '';
    if (path.endsWith('.test.ts')) visit(file, path, []);
  }
  return [...byProject.values()].flat();
}

/** `walk` as one `--test-list` line. */
const lineOf = ({ project, file, titles }) => [`[${project}]`, file, ...titles].join(` ${TEST_LIST_DELIMITER} `);

/** Whether Playwright would run `walk` for `line`: it reads the file a line at a time, splits each on the delimiter, trims each part, and matches a test whose titles start with the line's. */
function selects(line, walk) {
  if (line.includes('\n')) return false;
  const [project, file, ...titles] = line.split(TEST_LIST_DELIMITER).map((part) => part.trim());
  return project === `[${walk.project}]` && file === walk.file && titles.length <= walk.titles.length && titles.every((title, at) => title === walk.titles[at]);
}

/**
 * The `--test-list` lines for the tests `include` keeps (all of them by
 * default), or `{ lines: null, reason }` where some test of the whole listing
 * would not be selected by exactly one line: a title holding the delimiter or a
 * line break, or edged with spaces, matches none, and a title that begins
 * another test's path matches that test too. Proved over every test, not only
 * the kept ones, so a wrong title is never kept or left out by accident. The
 * caller then runs every test rather than drop or repeat one.
 *
 * @param {(walk: { project: string, file: string, titles: string[] }) => boolean} [include]
 */
export function listTests(listing, include = () => true) {
  const walks = projectWalksIn(listing);
  const lines = walks.map(lineOf);
  const misnamed = walks.find((walk) => lines.filter((line) => selects(line, walk)).length !== 1);
  if (misnamed) {
    return { lines: null, reason: `"${misnamed.titles.join(' / ')}" in ${misnamed.file} is not named by exactly one test-list line; keep "${TEST_LIST_DELIMITER}", line breaks and edge spaces out of its titles, and give it a title no other test's path starts with` };
  }
  return { lines: lines.filter((_, at) => include(walks[at])), reason: null };
}

/**
 * The `--test-list` lines for `shard` (`{ index, total }`): every `total`th of
 * the tests `include` keeps, from the shard's own index on, so a selection is
 * dealt as evenly as a full run. `{ lines: null, reason }` as in `listTests`.
 */
export function dealShard(listing, shard, include = () => true) {
  const { lines, reason } = listTests(listing, include);
  return lines ? { lines: lines.filter((_, at) => at % shard.total === shard.index - 1), reason: null } : { lines: null, reason };
}
