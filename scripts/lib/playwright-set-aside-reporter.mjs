//
// A Playwright reporter that ends a run by saying how long the set-aside list is and which tests it left out
// (set-aside.mjs). Listed in playwright.config.ts and in the `--reporter=` list of scripts/ci-e2e.mjs, which overrides
// the configuration's. It prints nothing for `--list`, whose JSON ci-e2e.mjs parses, and never fails the run.
//
// It imports nothing the tests load: Playwright loads a reporter as an ES module and what a test imports as CommonJS,
// and a file loaded both ways in one process fails whichever comes second, every test included. So it reads the note
// the fixture leaves on a test it skipped (`skipNote`), and counts the list's lines itself.
//

import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

export default class PlaywrightSetAsideReporter {
  // A map, since a test is left out once on each device.
  left = new Map();

  onBegin(config) {
    this.root = dirname(config.configFile);
  }

  onTestEnd(test, result) {
    if (result.status !== 'skipped') return;
    const note = test.annotations.find((one) => one.description?.startsWith('set aside, issue '))?.description;
    if (!note) return;
    // ['', project, file, ...describe titles, title]
    const name = test.titlePath().slice(3).join(' > ');
    const file = relative(this.root, test.location.file).replace(/\\/g, '/');
    this.left.set(`${file}: ${name}`, note.replace('set aside, ', ''));
  }

  onEnd() {
    if (process.argv.includes('--list')) return;
    let listed = 0;
    try {
      const text = readFileSync(process.env.COCKPIT_SET_ASIDE_LIST || join(this.root, 'tests/set-aside.jsonl'), 'utf8');
      listed = text.split('\n').filter((line) => line.trim() !== '').length;
    } catch {
      // The fixture has already warned that the list could not be read.
    }
    if (listed === 0) console.log('\nSet aside: nothing is on the list.');
    else console.log([`\nSet aside: ${listed} on the list, ${this.left.size} left out of this run.`, ...[...this.left].map(([test, note]) => `  ${test} (${note})`)].join('\n'));
  }

  printsToStdio() {
    return false;
  }
}
