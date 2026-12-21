/**
 * The bundle gate (docs/architecture.md, "Performance budgets"): the JavaScript
 * a cold open has to fetch stays under 276KB compressed, and any one file
 * fetched separately under 272KB.
 *
 * **Two lines, not one.** Charging a lazy chunk to the entry would make
 * splitting pointless - the editor behind the Item's form is 135KB compressed
 * and never on the cold-open path, and a single combined budget would be
 * failing today with nothing wrong. What makes a chunk lazy is exactly what
 * keeps it off that path: nothing the entry document references reaches it.
 *
 * **Everything built is on one line or the other, and nothing is unmeasured.**
 * The service worker and its registration script are emitted beside `assets/`
 * rather than inside it, and `registerSW.js` is referenced by the entry
 * document - so a gate that read only `assets/` left a file the cold open
 * fetches out of the sum it exists to hold.
 *
 * Pure but for one directory walk, so all of it is tested by `node --test` with
 * no build and no install (the Scripts step of `checks` in .github/workflows/ci.yml).
 */

import { readdirSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';

export const INITIAL_BUDGET_BYTES = 276 * 1024;
export const SEPARATE_BUDGET_BYTES = 272 * 1024;

/**
 * Chunks no visit downloads unless it asks for them, so the service worker must
 * not fetch them ahead: the assistant's chat, which is of no use offline
 * (`globIgnores`, apps/web/vite.config.ts). Named as the build names them.
 */
export const ONLY_WHEN_ASKED = ['AssistantHere'];

/**
 * Every JavaScript file a build emitted, wherever it put it, named by its path
 * below the build directory.
 *
 * The whole tree rather than `assets/`: Vite's PWA plugin writes `sw.js`,
 * `workbox-*.js` and `registerSW.js` beside it, and the entry document
 * references the last of those - so reading only `assets/` left a file every
 * cold open fetches out of the sum this exists to hold.
 */
export function javascriptIn(build, within = build) {
  const found = [];
  for (const entry of readdirSync(within, { withFileTypes: true })) {
    const path = join(within, entry.name);
    if (entry.isDirectory()) found.push(...javascriptIn(build, path));
    else if (entry.name.endsWith('.js')) found.push(relative(build, path).split(sep).join(posix.sep));
  }
  return found.sort();
}

/**
 * Which built files a cold open fetches: the ones the entry document names,
 * plus everything they pull in.
 *
 * Read out of the HTML rather than out of Rollup's metadata, because the HTML
 * is what the browser obeys. Vite writes the entry as a `<script type=module>`
 * and each of its static imports as a `<link rel=modulepreload>`; a chunk
 * reached only through `import()` appears in neither.
 *
 * Kept as the path below the build directory rather than as a bare filename,
 * so two files that differ only by folder are two files here as well.
 */
export function referencedByTheDocument(html) {
  const named = new Set();
  for (const [, reference] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    named.add(reference.replace(/^\.?\//, ''));
  }
  return named;
}

/**
 * What each budget is spending, and what is over.
 *
 * @param {{ file: string, bytes: number }[]} assets every built JavaScript file, compressed,
 *   named by its path below the build directory
 * @param {Set<string>} referenced what {@link referencedByTheDocument} found
 * @param {{ initial: number, separate: number }} budget the cap each line is measured against
 */
export function whatTheBundleCosts(
  assets,
  referenced,
  budget = { initial: INITIAL_BUDGET_BYTES, separate: SEPARATE_BUDGET_BYTES },
) {
  const initial = assets.filter(({ file }) => referenced.has(file));
  const separate = assets.filter(({ file }) => !referenced.has(file));
  const initialBytes = initial.reduce((total, { bytes }) => total + bytes, 0);

  const over = [];
  if (initialBytes > budget.initial) {
    over.push({ what: 'the initial bundle', bytes: initialBytes, budget: budget.initial });
  }
  for (const chunk of separate) {
    if (chunk.bytes > budget.separate) over.push({ what: chunk.file, bytes: chunk.bytes, budget: budget.separate });
  }

  return { initial, initialBytes, separate, over, budget };
}

/**
 * What is wrong with the chunks of {@link ONLY_WHEN_ASKED}: one the build no
 * longer makes, which means its code is in another file every visit may fetch,
 * one the page opens with, or one the service worker fetches ahead.
 *
 * @param {string[]} files every built JavaScript file
 * @param {Set<string>} referenced what {@link referencedByTheDocument} found
 * @param {string} serviceWorker the text of the built `sw.js`, which names what it fetches ahead
 */
export function fetchedWithoutAsking(files, referenced, serviceWorker, names = ONLY_WHEN_ASKED) {
  return names.flatMap((name) => {
    const file = files.find((one) => posix.basename(one).startsWith(`${name}-`));
    if (!file) return [`${name}: no chunk of its own in the build`];
    return [
      ...(referenced.has(file) ? [`${file}: fetched as the app opens`] : []),
      ...(serviceWorker.includes(file) ? [`${file}: fetched ahead by the service worker`] : []),
    ];
  });
}

/** The report, as the build job prints it. */
export function asALine({ file, bytes }) {
  return `${(bytes / 1024).toFixed(1).padStart(7)}KB  ${file}`;
}
