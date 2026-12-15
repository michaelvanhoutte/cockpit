//
// Reads the set-aside list from disk for the things that run (the Vitest plugin, the Playwright fixture and the two
// commands); every rule over it is in set-aside.mjs.
//
// Two environment variables, read here and nowhere else:
//   COCKPIT_SET_ASIDE_LIST  a path to read instead of tests/set-aside.jsonl (the runners' own tests use a scratch one)
//   COCKPIT_SET_ASIDE       `only` reverses the hook, so only the listed tests run: the nightly run uses it
//

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { LIST_PATH, listWarnings, usableList } from './set-aside.mjs';

// No `import.meta` in this file, and the repository root is passed in: Playwright transpiles what a test imports to
// CommonJS, where `import.meta` is a syntax error (playwright.config.ts says the same).

/** Where the list is: the variable's path, else the repository's own under `root`. */
export const listFile = (root, env = process.env) => env.COCKPIT_SET_ASIDE_LIST || join(root, LIST_PATH);

/** `only` where the nightly run asks for the listed tests alone, else `skip`. */
export const modeOf = (env = process.env) => (env.COCKPIT_SET_ASIDE === 'only' ? 'only' : 'skip');

/**
 * The entries a run skips by, and the warnings that say why there are none where the list is missing or has a line
 * that cannot be read: nothing is skipped then.
 */
export function readSetAside({ root, env = process.env, file = listFile(root, env), warn = (line) => console.error(line) }) {
  let entries = [];
  if (!existsSync(file)) {
    for (const line of listWarnings({ problems: [] }, file, true)) warn(line);
    return { entries, file, mode: modeOf(env) };
  }
  try {
    const list = usableList(readFileSync(file, 'utf8'));
    for (const line of listWarnings(list, file)) warn(line);
    entries = list.entries;
  } catch (error) {
    warn(`${file} could not be read (${error.message}), so no test is set aside.`);
  }
  return { entries, file, mode: modeOf(env) };
}
