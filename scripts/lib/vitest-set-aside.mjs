//
// The Vitest half of the set-aside list (set-aside.mjs). A package's Vitest configuration lists `setAsidePlugin()`, and
// every run of it then skips the tests on the list (vitest-set-aside-setup.mjs) and ends by saying which it left out and
// how long the list is, whatever `--reporter` the run was started with: scripts/ci-test.mjs overrides the configuration's
// reporters, so the summary is not one of them.
//
// A plugin rather than an option because Vite merges what it adds into what a configuration already has: the setup file
// into its `setupFiles`, the list into its `provide`.
//

import { fileURLToPath } from 'node:url';

import { readSetAside } from './set-aside-list.mjs';
import { SET_ASIDE_NOTE, findEntry, renderRound } from './set-aside.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const setupFile = fileURLToPath(new URL('./vitest-set-aside-setup.mjs', import.meta.url));

/** Says at the end of a run which listed tests it left out. */
class SetAsideSummary {
  constructor(entries, mode) {
    this.entries = entries;
    this.mode = mode;
  }

  onTestRunEnd(modules) {
    const skipped = [];
    for (const module of modules) {
      for (const test of module.children.allTests()) {
        const result = test.result();
        if (result.state !== 'skipped' || !result.note?.startsWith(SET_ASIDE_NOTE)) continue;
        const entry = findEntry(this.entries, module.moduleId, test.fullName);
        if (entry) skipped.push(entry);
      }
    }
    console.log(`\n${renderRound({ listed: this.entries.length, skipped })}${this.mode === 'only' ? '\nOnly the listed tests ran.' : ''}`);
  }
}

/** The Vite plugin a Vitest configuration lists. `list` is a path to read instead of the repository's own list. */
export function setAsidePlugin({ list } = {}) {
  const { entries, mode } = readSetAside({ root, file: list });
  return {
    name: 'cockpit-set-aside',
    config: () => ({ test: { setupFiles: [setupFile], provide: { setAside: { entries, mode } } } }),
    configureVitest({ vitest }) {
      // Once per run, though a workspace calls this for each of its projects. Added to the reporters the run resolved, which is before they are created.
      if (vitest.config.reporters.some((reporter) => reporter instanceof SetAsideSummary)) return;
      vitest.config.reporters.push(new SetAsideSummary(entries, mode));
    },
  };
}
