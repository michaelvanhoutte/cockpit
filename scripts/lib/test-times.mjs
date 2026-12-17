//
// How long each test took, kept from `main`'s runs and judged on a pull request
// (issue 2358).
//
// **On a push to `main`** each Test runner and each E2E shard writes one record
// per test, which CI uploads as an artifact. The merge check reads two of them to
// name what grew (scripts/lib/test-time-limit.mjs).
//
// **On a pull request** a test the change adds or edits fails the job when it
// took longer than its limit. A test the change did not touch is never judged:
// the same test swings 2 to 4 times between runs, and a slow one may stay until
// it is next changed. "Edits" is a diff of the test file with an added, changed
// or removed line inside the test, from the line it starts on to the line it ends
// on.
//
// Pure: the source and the diff of a file are arguments, so each rule is asserted
// by `node --test`.
//

import { API_ON_CLOUDFLARE } from './test-shards.mjs';

/** One test as kept: where it is written, the outer describe it sits under, its name and how long it took. */
export const recordOf = ({ kind, suite = null, file, line, name, ms, project = null }) => ({
  kind,
  suite,
  file,
  line: line ?? null,
  area: name.includes(' > ') ? name.split(' > ')[0] : null,
  name,
  ms: Math.round(ms),
  project,
});

/** The records of a Vitest suite's report: its `timings`, which carry each test's line. */
export function vitestRecords(suite, timings) {
  return timings.map(({ file, name, duration, line }) => recordOf({ kind: 'vitest', suite, file, line, name, ms: duration }));
}

/**
 * The records of a Playwright JSON report: each test once per project, from its last result, with a test that was skipped
 * or set aside left out. Files are as the report gives them, relative to tests/e2e, and `prefix` puts the folder back.
 */
export function playwrightRecords(report, prefix = 'tests/e2e/') {
  const found = [];
  const visit = (suite, file, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const last = (test.results ?? []).at(-1);
        if (!last || last.status === 'skipped' || test.status === 'skipped') continue;
        found.push(recordOf({ kind: 'browser', file: `${prefix}${file}`, line: spec.line, name: [...titles, spec.title].join(' > '), ms: last.duration, project: test.projectName ?? null }));
      }
    }
    for (const child of suite.suites ?? []) visit(child, file, [...titles, child.title]);
  };
  for (const file of report?.suites ?? []) {
    const path = file.file ?? file.title ?? '';
    for (const spec of file.specs ?? []) visit({ specs: [spec] }, path, []);
    for (const outer of file.suites ?? []) visit(outer, path, [outer.title]);
  }
  return found;
}

// ---- Which lines a change touches

/** The lines the new side of a `git diff -U0` touches: `{ from, to }` for added or changed lines, and for a removal `{ from: n, to: n, removed: true }` where n is the line it followed. */
export function touchedLines(diff) {
  const found = [];
  for (const match of String(diff ?? '').matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    found.push(count === 0 ? { from: start, to: start, removed: true } : { from: start, to: start + count - 1 });
  }
  return found;
}

/** A whole `git diff` as each file's own part, by the path it has now. */
export function patchesIn(diff) {
  const found = new Map();
  for (const part of String(diff ?? '').split(/^(?=diff --git )/m)) {
    // Git ends the line with a tab where the path holds a space.
    const path = /^\+\+\+ b\/(.*?)\t?\r?$/m.exec(part)?.[1];
    if (path) found.set(path, part);
  }
  return found;
}

const indentOf = (line) => /^\s*/.exec(line)[0].length;
const opens = (line) => (line.match(/\(/g) ?? []).length - (line.match(/\)/g) ?? []).length;

/**
 * Where the test reported on `line` begins. The runner reports the call that takes the test's body, which for a table
 * (`it.each([ ...rows ])('name', ...)`) is the line after the rows: the table starts at the `.each(` line above it.
 */
export function testStart(lines, line) {
  const first = (lines[line - 1] ?? '').trim();
  if (!/^[\])}]/.test(first)) return line;
  const indent = indentOf(lines[line - 1]);
  for (let at = line - 1; at >= 1; at -= 1) {
    if (indentOf(lines[at - 1]) === indent && /\.each\(|^(it|test)\(/.test(lines[at - 1].trim())) return at;
  }
  return line;
}

/**
 * The last line of the test that starts on `start` (1-based): the call's own line where it closes there, else the first later
 * line at the start's indentation that begins with `})` or `)`, and never past the line before the next test starts.
 */
export function testEnd(lines, start, nextStart = Infinity) {
  const limit = Math.min(lines.length, nextStart - 1);
  const first = lines[start - 1] ?? '';
  if (opens(first) <= 0 && /[)\]]\s*;?\s*$/.test(first.trim())) return start;
  const indent = indentOf(first);
  for (let at = start + 1; at <= limit; at += 1) {
    const line = lines[at - 1];
    if (indentOf(line) === indent && /^(\}\)|\))/.test(line.trim())) return at;
  }
  return Math.max(start, limit);
}

/** Whether a change to `touched` lines lands inside the test spanning `start` to `end`. */
export const touches = (touched, start, end) =>
  touched.some((t) => (t.removed ? t.from >= start && t.from < end : t.from <= end && t.to >= start));

// ---- Judging

/** The most a test of each kind may take, in milliseconds, from the limit file. */
export const limitsOf = (limit) => ({ vitest: limit.backendOrScreenTestSeconds * 1000, browser: limit.browserTestSeconds * 1000 });

/**
 * The tests a change adds or edits that took longer than their limit.
 *
 * @param {object} input
 * @param {ReturnType<typeof recordOf>[]} input.records every test the run timed
 * @param {{ vitest: number, browser: number }} input.limits milliseconds, from `limitsOf`
 * @param {(file: string) => string | null} input.source the file's text now, null where it cannot be read
 * @param {(file: string) => string} input.diff the file's part of `git diff -U0` against the merge-base, empty where it did not change
 * @returns {{ over: { file: string, name: string, ms: number, limit: number }[], judged: number, skipped: string[] }} `skipped` names a file that could not be read
 */
export function judgeTests({ records, limits, source, diff }) {
  const byFile = new Map();
  for (const r of records) {
    // The API's run on Cloudflare's simulation is slower by design.
    if (r.kind === 'vitest' && r.suite === API_ON_CLOUDFLARE) continue;
    if (r.line === null) continue;
    byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
  }
  const over = [];
  const skipped = [];
  let judged = 0;
  for (const [file, tests] of byFile) {
    const touched = touchedLines(diff(file));
    if (touched.length === 0) continue;
    const text = source(file);
    if (text === null) {
      skipped.push(file);
      continue;
    }
    const lines = text.split(/\r?\n/);
    const startOf = new Map(tests.map((t) => [t.line, testStart(lines, t.line)]));
    const starts = [...new Set(startOf.values())].sort((a, b) => a - b);
    const ends = new Map(starts.map((start, i) => [start, testEnd(lines, start, starts[i + 1] ?? Infinity)]));
    for (const t of tests) {
      const start = startOf.get(t.line);
      if (!touches(touched, start, ends.get(start))) continue;
      judged += 1;
      const limit = limits[t.kind];
      if (t.ms > limit) over.push({ file: t.file, name: t.name, ms: t.ms, limit, project: t.project });
    }
  }
  return { over, judged, skipped };
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

/** The failure text for the tests that were over: each with its file, title, time and limit, and what to do. */
export function overText(over) {
  const lines = over.map((t) => `${t.file} › ${t.name}${t.project ? ` (${t.project})` : ''} took ${seconds(t.ms)}, over its limit of ${seconds(t.limit)}.`);
  return [`${over.length === 1 ? 'A test this change adds or edits is' : `${over.length} tests this change adds or edits are`} slower than a test may be:`, ...lines.map((line) => `  ${line}`), 'Make it faster, or cut it back to the normal way the feature is used. The limits are in apps/harness-monitor/src/test-time-limit.json, and only the engineer raises them.'].join('\n');
}
