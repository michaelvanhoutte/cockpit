//
// The Vitest half of the set-aside list (set-aside.mjs): a setup file that vitest-set-aside.mjs adds to every run.
// Before each test it skips one that is on the list, or, where the run asked for `only` the listed tests (the nightly
// run), one that is not.
//
// It runs under Node and inside workerd (@cloudflare/vitest-plugin), so it reads no file and no environment variable:
// the list and the mode arrive through `provide`.
//

import { beforeEach, inject } from 'vitest';

import { NOT_LISTED_NOTE, findEntry, skipNote } from './set-aside.mjs';

const { entries, mode } = inject('setAside');

/** A test's full name: its describe titles and its own, joined by ` > `, the form failed-tests.mjs records. */
function fullName(task) {
  const names = [];
  for (let at = task; at && !('filepath' in at); at = at.suite) names.unshift(at.name);
  return names.join(' > ');
}

beforeEach((context) => {
  const entry = findEntry(entries, context.task.file.filepath, fullName(context.task));
  if (mode === 'only') {
    if (!entry) context.skip(NOT_LISTED_NOTE);
  } else if (entry) {
    context.skip(skipNote(entry));
  }
});
