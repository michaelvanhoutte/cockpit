//
// A Playwright reporter that ends a run by saying how long the set-aside list is and which walks it left out
// (set-aside.mjs). Listed in playwright.config.ts and in the `--reporter=` list of scripts/ci-e2e.mjs, which overrides
// the configuration's. It prints nothing for `--list`, whose JSON ci-e2e.mjs parses, and never fails the run.
//

import { dirname } from 'node:path';

import { readSetAside } from './set-aside-list.mjs';
import { SET_ASIDE_NOTE, findEntry, renderRound } from './set-aside.mjs';
import { walkName } from './playwright-set-aside.mjs';

export default class PlaywrightSetAsideReporter {
  skipped = new Map();

  onBegin(config) {
    this.root = dirname(config.configFile);
  }

  onTestEnd(test, result) {
    if (result.status !== 'skipped' || !test.annotations.some((one) => one.description?.startsWith(SET_ASIDE_NOTE))) return;
    const { entries } = readSetAside({ root: this.root, warn: () => {} });
    const entry = findEntry(entries, test.location.file, walkName(test.titlePath(), test.location.file));
    if (entry) this.skipped.set(`${entry.file}\0${entry.name}`, entry);
  }

  onEnd() {
    if (process.argv.includes('--list')) return;
    const { entries } = readSetAside({ root: this.root, warn: () => {} });
    console.log(`\n${renderRound({ listed: entries.length, skipped: [...this.skipped.values()] })}`);
  }

  printsToStdio() {
    return false;
  }
}
