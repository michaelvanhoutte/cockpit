//
// What scripts/ci-test.mjs and scripts/ci-e2e.mjs do with each test's time
// (scripts/lib/test-times.mjs holds the rules): on a push to `main` keep it as a
// file CI uploads, on a pull request judge the tests the change adds or edits.
//
// Neither ever throws: keeping the times can only add to a run, and a judging that
// errors warns and leaves the result as the tests made it.
//

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { judgeTests, limitsOf, overText, patchesIn } from './test-times.mjs';

export const LIMIT_FILE = 'apps/harness-monitor/src/test-time-limit.json';

/** Writes the records to `file`; false, with a warning, where it could not. */
export function keepTimes(file, records, warn) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ records })}\n`);
    return true;
  } catch (error) {
    warn(`The test times could not be kept (${error.message}); this run's result is unchanged.`);
    return false;
  }
}

/**
 * The failure text for the tests of this change that were over their limit, or null where none was or the judging could not be done.
 *
 * @param {{ root: string, records: object[], mergeBase: string | null, warn: (message: string) => void, say?: (message: string) => void }} input `say` gets how many tests were held, so a check that held none shows it
 */
export function judgeChange({ root, records, mergeBase, warn, say = () => {} }) {
  try {
    if (!mergeBase) throw new Error('there is no merge-base to diff against');
    const limits = limitsOf(JSON.parse(readFileSync(join(root, LIMIT_FILE), 'utf8')));
    const read = (file) => {
      try {
        return readFileSync(join(root, file), 'utf8');
      } catch {
        return null;
      }
    };
    // One diff for every test file, with renames followed, so a moved file's untouched tests are not read as added.
    const patches = patchesIn(
      execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', mergeBase, '--', '*.test.*', '*.setup.*'], {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
      }),
    );
    const { over, judged, skipped } = judgeTests({ records, limits, source: read, diff: (file) => patches.get(file) ?? '' });
    if (skipped.length > 0) warn(`Could not judge the tests of ${skipped.join(', ')}: the file could not be read.`);
    say(`${judged} timed ${judged === 1 ? 'test is' : 'tests are'} added or edited by this change and held to the limit on a single test; ${over.length} over it.`);
    return over.length === 0 ? null : overText(over);
  } catch (error) {
    warn(`The tests this change adds or edits were not judged for their time (${error.message}); this run's result is unchanged.`);
    return null;
  }
}
