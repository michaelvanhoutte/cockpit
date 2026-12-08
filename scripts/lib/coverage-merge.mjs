//
// The Test runners' coverage as one file per package (issue 2228): each part of the API's suite
// writes its own `coverage-final.json`, and Test Explorer reads one. The format
// is istanbul's: a map from a source file to its statement, function and branch
// locations and the counters of how often each was hit.
//
// A count hit on any runner is a hit, so counters for the same file are added,
// and a file only one part loaded is kept as it is. Written by hand rather than
// with istanbul-lib-coverage, which is installed only below Vitest's coverage
// provider and not as a dependency of anything here, and the fan-in runs
// without an install.
//
// Pure: no filesystem, so each rule is asserted by `node --test`.
//

/** Adds `from`'s counters (`{ id: count }`) into a copy of `into`'s, by id. */
function addCounts(into, from) {
  const added = { ...into };
  for (const [id, count] of Object.entries(from ?? {})) added[id] = (added[id] ?? 0) + count;
  return added;
}

/** Adds branch counters (`{ id: [count per path] }`), path by path. */
function addBranchCounts(into, from) {
  const added = { ...into };
  for (const [id, counts] of Object.entries(from ?? {})) added[id] = counts.map((count, at) => count + (into[id]?.[at] ?? 0));
  return added;
}

/**
 * Two parts' entries for the same source file as one. Both were instrumented from
 * the same source, so their locations match; where they do not, the file was
 * different between the parts and the merge says which rather than add counts
 * that mean different things.
 */
function mergeFile(path, a, b) {
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  if (!same(a.statementMap, b.statementMap) || !same(a.fnMap, b.fnMap) || !same(a.branchMap, b.branchMap)) {
    throw new Error(`${path} was instrumented differently in two parts, so their counts cannot be added`);
  }
  return { ...a, s: addCounts(a.s, b.s), f: addCounts(a.f, b.f), b: addBranchCounts(a.b, b.b) };
}

/**
 * Every runner's `coverage-final.json` files as one per package. `files` are
 * `{ path, coverage }`, `path` being where the file sits in the repository
 * (`apps/api/coverage/coverage-final.json`) and `coverage` its parsed content;
 * the result maps each such path to the merge of every part written there, so a
 * package that ran whole on one runner comes out as it went in.
 */
export function mergeCoverageParts(files) {
  const byPath = new Map();
  for (const { path, coverage } of files) byPath.set(path, [...(byPath.get(path) ?? []), coverage]);
  return Object.fromEntries([...byPath].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, parts]) => [path, mergeCoverage(parts)]));
}

/** The coverage maps (`coverage-final.json`, parsed) of the same package's parts as one. */
export function mergeCoverage(parts) {
  const merged = {};
  for (const part of parts) {
    for (const [path, file] of Object.entries(part)) merged[path] = merged[path] ? mergeFile(path, merged[path], file) : file;
  }
  return merged;
}
