/**
 * The area registry: tools/test-explorer/README.md, "The area registry".
 *
 * Loads concepts.json and matches source files against each area's glob
 * patterns. A file can legitimately match more than one area's patterns now
 * — the testing skill ("Name it after the product, not the mechanism") made the outer `describe` an undotted **feature
 * area** ("Capture", "Triage", "Offline") rather than a dotted entity, and a
 * single file like `apps/api/src/domain/items.ts` backs several of those
 * areas as different rules in the same file (`captureItem` for Capture,
 * `applySetStatus`/`applySnoozeUntil` for Triage and Offline). The original
 * "exactly one concept per file" invariant assumed the dotted-entity shape
 * and does not survive that change.
 *
 * A file matching zero registered areas falls into the implicit
 * `infrastructure` bucket, same as before.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { countBranchGaps, INFRASTRUCTURE_KEY, INFRASTRUCTURE_LABEL, LEVEL_IDS } from '../model.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Reads the registry from this tool's own package (tools/test-explorer/concepts.json),
 * not from the `--repo` target — it is this tool's own checked-in config, not
 * something looked up inside whatever tree it happens to be pointed at.
 *
 * @returns {{ key: string, label: string, sourcePatterns: string[] }[]}
 */
export function loadConcepts() {
  const file = path.join(here, '../../concepts.json');
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  return parsed.concepts;
}

/** Where the list of files judged not worth a test lives: beside concepts.json, in this tool's own package. */
export const NOT_WORTH_A_TEST = path.join(here, '../../not-worth-a-test.json');

/**
 * The files judged not worth a test, checked against the files the analyzer
 * walks: each entry that names a walked file once, with a reason and how many
 * of its statements were not run when decided, is carried; every other is a
 * problem, named, which `--check-concepts` fails on. A missing file is an
 * empty list.
 *
 * @param {string} file the list's path
 * @param {Set<string>} walked repo-relative source files the analyzer walks
 * @returns {{ decided: { file: string, reason: string, notRun: number }[], problems: string[] }}
 */
export function loadNotWorthATest(file, walked) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { decided: [], problems: [] };
    return { decided: [], problems: [`${path.basename(file)} is not JSON: ${error.message}`] };
  }
  const entries = parsed?.files;
  if (!Array.isArray(entries)) return { decided: [], problems: [`${path.basename(file)} has no "files" list.`] };
  const decided = [];
  const problems = [];
  const seen = new Set();
  entries.forEach((entry, i) => {
    if (typeof entry?.file !== 'string' || entry.file === '') {
      problems.push(`entry ${i + 1} names no file.`);
      return;
    }
    const named = JSON.stringify(entry.file);
    if (!walked.has(entry.file)) problems.push(`${named} is not a source file the analyzer walks: fix the path, or remove the entry if the file has gone.`);
    else if (seen.has(entry.file)) problems.push(`${named} is listed twice.`);
    else if (typeof entry.reason !== 'string' || entry.reason.trim() === '') problems.push(`${named} gives no reason.`);
    else if (!Number.isInteger(entry.notRun) || entry.notRun < 0) problems.push(`${named} does not say how many of its statements were not run when it was decided ("notRun").`);
    else decided.push({ file: entry.file, reason: entry.reason, notRun: entry.notRun });
    seen.add(entry.file);
  });
  return { decided, problems };
}

/** Converts one glob pattern (using '*' and '**') into a RegExp anchored to a repo-relative path. */
function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      out += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (c === '*') {
      out += '[^/]*';
    } else if ('.+^${}()|[]\\'.includes(c)) {
      out += '\\' + c;
    } else {
      out += c;
    }
  }
  return new RegExp(`^${out}$`);
}

/**
 * @param {{ key: string, sourcePatterns: string[] }[]} concepts
 * @param {string} relPath repo-relative file path
 * @returns {string[]} every area key whose patterns match this file — can be more than one (see module doc)
 */
export function matchingConcepts(concepts, relPath) {
  const hits = [];
  for (const concept of concepts) {
    for (const pattern of concept.sourcePatterns) {
      if (globToRegExp(pattern).test(relPath)) {
        hits.push(concept.key);
        break;
      }
    }
  }
  return hits;
}

/**
 * Resolves every tracked source file to the area(s) it belongs to (or
 * `infrastructure` when it matches none). Multi-membership is expected, not
 * an error — see module doc.
 *
 * @param {{ key: string, sourcePatterns: string[] }[]} concepts
 * @param {string[]} relPaths repo-relative source file paths
 * @returns {Map<string, string[]>} file -> area keys (never empty; ['infrastructure'] when unmatched)
 */
export function resolveFiles(concepts, relPaths) {
  const byFile = new Map();
  for (const relPath of relPaths) {
    const hits = matchingConcepts(concepts, relPath);
    byFile.set(relPath, hits.length ? hits : [INFRASTRUCTURE_KEY]);
  }
  return byFile;
}

export function withInfrastructure(concepts) {
  return [...concepts, { key: INFRASTRUCTURE_KEY, label: INFRASTRUCTURE_LABEL, sourcePatterns: [] }];
}

/**
 * Turns the flat registry into a tree via each entry's optional `parent` key
 * (tools/test-explorer/README.md, "The area registry") — the rows nest the way the
 * product does, a Workspace holding an Inbox and Dashboards, without the
 * describe convention having to encode any of it: a reorganisation is a line in
 * the registry rather than a rename across test code.
 *
 * `makeNode(concept)` builds the per-node payload (counts, rules, etc.) —
 * kept as a callback so this function stays pure tree-shaping and the caller
 * (analyze/index.js) owns what data actually lands on each node.
 *
 * @param {{ key: string, parent?: string }[]} concepts
 * @param {(concept: object) => object} makeNode
 * @returns {{ tree: object[], warnings: string[] }}
 *   tree is the root nodes (no parent, or a parent that doesn't resolve — reported as a warning
 *   rather than dropped, since a typo'd parent must never silently swallow a whole area's rows).
 */
export function buildTree(concepts, makeNode) {
  const warnings = [];
  const byConceptKey = new Map(concepts.map((c) => [c.key, c]));
  const byKey = new Map(concepts.map((c) => [c.key, { ...makeNode(c), children: [] }]));

  /** True when walking `parent` pointers from `key` returns to `key` itself. */
  function inCycle(key) {
    let current = byConceptKey.get(key);
    const seen = new Set();
    while (current?.parent) {
      if (seen.has(current.key)) return true;
      seen.add(current.key);
      current = byConceptKey.get(current.parent);
    }
    return false;
  }

  const roots = [];
  for (const concept of concepts) {
    const node = byKey.get(concept.key);
    if (!concept.parent) {
      roots.push(node);
      continue;
    }
    const parent = byKey.get(concept.parent);
    if (!parent) {
      warnings.push(`"${concept.key}" names "${concept.parent}" as its parent, which is not a registered area; rendered as a root.`);
      roots.push(node);
      continue;
    }
    if (inCycle(concept.key)) {
      warnings.push(`"${concept.key}"'s parent chain cycles back to itself through "${concept.parent}"; rendered as a root.`);
      roots.push(node);
      continue;
    }
    parent.children.push(node);
  }

  return { tree: roots, warnings };
}

/**
 * Gives every node what its whole subtree holds, and where it sits.
 *
 * A row that holds other rows has nothing filed against its own name — no test
 * says `describe('Workspaces')` — so on its own numbers it reads as an
 * untested part of the product on the page whose job is to say what is
 * untested, and collapsing it hides everything underneath. Each row therefore
 * carries both: `counts` stays its own (the Rules tab lists exactly those),
 * and `subtree` is what it plus everything under it holds.
 *
 * Branches are counted once per file, not summed. One source file
 * legitimately belongs to several areas ("The area registry" in
 * tools/test-explorer/README.md), and `Menu.tsx` under both Dashboards and Panels
 * holds its gaps once, not twice. They go through `countBranchGaps` in
 * model.js, which the masthead's totals share so the two cannot drift.
 *
 * A level that is `null` is n/a rather than zero, so a total ignores the nulls
 * and stays null only when every node in the subtree is n/a: summing "unknown"
 * as zero is what would let the page report a gap that nobody has measured as
 * no gap at all.
 *
 * @param {object[]} tree root nodes, each already carrying counts/rules/gaps
 * @returns {object[]} the same tree, annotated in place
 */
export function annotateTree(tree) {
  for (const root of tree) annotate(root, []);
  return tree;
}

/** Returns every node in this one's subtree, itself included, so its parent can total them. */
function annotate(node, ancestorLabels) {
  node.path = ancestorLabels;
  const below = node.children.flatMap((child) => annotate(child, [...ancestorLabels, node.label]));

  const inSubtree = [node, ...below];
  const counts = {};
  for (const id of LEVEL_IDS) {
    const known = inSubtree.map((n) => n.counts[id]).filter((c) => c !== null);
    counts[id] = known.length ? known.reduce((a, b) => a + b, 0) : null;
  }

  // Counted once per file by `countBranchGaps`, which the masthead's totals
  // also use — the two must agree, or the page total prints smaller than a row
  // beneath it.
  const measured = inSubtree.filter((n) => n.branchesNothingTakes !== null);

  node.subtree = {
    counts,
    branchesNothingTakes: measured.length ? countBranchGaps(measured) : null,
  };
  return inSubtree;
}

/**
 * The mechanical check CI runs (tools/test-explorer/README.md, "The concepts.json CI check"): every feature area a
 * test file actually declares (its outer describe) must be a registered
 * area. This replaced the original "every source file matches exactly one
 * area" check, which stopped being a coherent invariant once multi-membership
 * became normal — there was nothing left for it to reject. Anchoring the
 * check to describe names instead keeps the same property the file-overlap
 * check was after: a typo'd or forgotten area name fails the build with a
 * one-line, reviewable fix, rather than silently reading as zero everywhere.
 *
 * @param {{ key: string }[]} concepts
 * @param {string[]} usedAreaNames every outer describe text found across all test files
 * @returns {string[]} area names used in tests but not present in concepts.json
 */
export function unregisteredAreas(concepts, usedAreaNames) {
  const known = new Set(concepts.map((c) => c.key));
  return [...new Set(usedAreaNames)].filter((name) => !known.has(name)).sort();
}
