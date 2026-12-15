/**
 * What to do about each rule that forces E2E to run every spec, in the rule's
 * own words. A rule absent from here gets `unknownAdvice`.
 *
 * The rule names are the ones scripts/lib/e2e-selection.mjs writes into the
 * record.
 */

const advice = {
  'push to main': 'Expected on a push to main, which runs everything by design; nothing to fix.',
  'not a pull request': 'Not a pull request event, so nothing to select from. Nothing to fix.',
  'diff unreadable': 'The job could not read the diff, so it ran every spec rather than guess. A recurring one is a CI fault: fix the checkout.',
  'no product file in the diff': 'Nothing in the diff places a walk, so every spec ran. A pull request that changes only tests or tooling lands here.',
  "the browser tests' stack":
    'The Playwright config, the job’s own scripts, what starts the stack, a Worker entry, a migration or the web build config is what every browser test starts from, so a change forces every test, and should.',
  'registry unreadable': 'The area registry at the merge-base could not be read, so no new area could be told and every test ran. A recurring one is a CI fault: fix the checkout’s depth.',
  'the tests cannot be listed': 'A test’s title cannot be named in a test list, so the round could not be narrowed and every test ran. Fix: rename the test the job’s log names.',
  'any tsconfig': 'A tsconfig can extend another package’s, so it forces every walk, and should.',
  lockfile: 'The lockfile changes what every walk installs, so it forces every spec, and should.',
  'any package.json': 'A package.json can change what every walk runs against, so it forces every spec.',
  'workflow or action': 'A workflow or action changes how the job itself runs, so it forces every spec.',
  'outside every package': 'A workflow, the lockfile or a root config forces every walk, and should.',
  'spec with no area': 'A changed browser test sits under no area, so every test ran. Fix: write it under an area’s describe.',
  // Rules the selection no longer writes, kept because stored periods still hold them.
  'e2e support, registry or config': 'Support code, the area registry or the Playwright config is shared by every walk, so it forces every spec, and should.',
  'owned by no concept':
    'The area registry cannot place this file, so every walk ran. A new source file or another tier’s test file lands here. Fix: place a file by what imports it (issue 1275, "Make the E2E (F3) selection fire: place a changed file by what imports it"), not by adding it to the registry.',
  'the selection failed': 'The selection step itself failed, so the job ran every spec. Read that job’s log for the cause.',
};

export const unknownAdvice = 'No advice is written for this rule yet.';

/** The advice for `rule`, or the neutral line where this page has none. */
export const adviceFor = (rule) => (Object.hasOwn(advice, rule) ? advice[rule] : unknownAdvice);
