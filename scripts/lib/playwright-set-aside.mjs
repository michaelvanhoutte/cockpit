//
// The Playwright half of the set-aside list (set-aside.mjs): one auto fixture that tests/e2e/support/app.ts puts on the
// `test` every browser test imports. It skips a listed test before the page opens or anything signs in, on both devices (a test
// has no project in the list), or, where the run asked for `only` the listed tests (the nightly run), skips every other.
// The sign-in setup project's own tests are never skipped, since the others load what they save.
//
// The fixture is a function here, not written out in app.ts, so the runners' own test (tests/runners/set-aside.test.mjs)
// starts a real Playwright on the very function the tests use.
//

import { dirname } from 'node:path';

import { readSetAside } from './set-aside-list.mjs';
import { NOT_LISTED_NOTE, findEntry, skipNote } from './set-aside.mjs';

let read;
let readFor;

/** The list for this run, read once per worker; the repository root is where playwright.config.ts is. */
function listed(configFile) {
  const key = `${process.env.COCKPIT_SET_ASIDE_LIST ?? ''}|${process.env.COCKPIT_SET_ASIDE ?? ''}`;
  if (readFor !== key) {
    read = readSetAside({ root: dirname(configFile) });
    readFor = key;
  }
  return read;
}

/** A test's full name as the failed-test record writes it: its describe titles and its own, joined by ` > `. */
export function walkName(titlePath, file) {
  const base = String(file).replace(/\\/g, '/').split('/').pop();
  const at = titlePath.findIndex((title) => String(title).replace(/\\/g, '/').split('/').pop() === base);
  return titlePath.slice(at + 1).join(' > ');
}

export const setAsideFixture = [
  async ({}, use, testInfo) => {
    const { entries, mode } = listed(testInfo.config.configFile);
    const entry = findEntry(entries, testInfo.file, walkName(testInfo.titlePath, testInfo.file));
    if (mode === 'only') {
      if (!entry && !/\.setup\.[cm]?[jt]s$/.test(testInfo.file)) testInfo.skip(true, NOT_LISTED_NOTE);
    } else if (entry) {
      testInfo.skip(true, skipNote(entry));
    }
    await use();
  },
  { auto: true },
];
