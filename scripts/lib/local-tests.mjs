//
// The test files a session runs for what it changed, which
// scripts/local-changes.mjs prints under its class line ("Tests: local runs take
// longer than CI because every change must run the full suites: run only the
// tests being changed", issue 2342). CLAUDE.md's Tests section is the rule;
// this is the lookup it asks for.
//
// A changed test file is its own command. A changed source file runs the test
// files of its name in the same package: the same name, or the name and a dot
// (`x.v3.test.ts` for `x.ts`), whatever its capitals and dashes (`item-form.test.ts`
// for `ItemForm.tsx`). Files outside every package (`scripts/`,
// `tests/lint/`, `tests/runners/`) are one group run by `pnpm test:node`. A source
// file is never matched to a `tests/e2e/` or `tests/contract/` file, which are
// slow or cost money: those run only when they are the changed file.
//
// Pure: the changed paths, the files that exist and the workspace packages come
// in as arguments, so each decision is asserted by `node --test` without a
// checkout.
//

import { basename } from 'node:path';

import { nameOf } from './e2e-selection.mjs';
import { isNonProduct, printable } from './what-changed.mjs';
import { SPECS } from './test-selection.mjs';

/** The extensions of a file that holds code a test can cover. */
const SOURCE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;

/** A declaration file holds no behaviour. */
const DECLARATION = /\.d\.ts$/;

/** A file named like a test. */
const TEST_FILE = /\.test\.(?:ts|tsx|js|jsx|mjs|cjs)$/;

/** The writing rules and the limits on length, the tests a documentation change runs. */
export const WRITING_RULES = 'scripts/lib/writing-rules.test.mjs';
export const DOCUMENT_LIMITS = 'scripts/lib/document-limits.test.mjs';

/** Where the Android widget's Gradle command is written down. */
const WIDGET_DOC = '.claude/skills/testing/references/android-widget.md';

/** A folder under a package whose files cost money or time and so are never run for a source file. */
const NEVER_BY_NAME = ['tests/contract/'];

/** Where files outside every package that node:test runs live. */
const ROOT_GROUP = ['scripts/', 'tests/lint/', 'tests/runners/'];

/** `path` as one shell word: bare where nothing in it needs quoting, single-quoted where it does. */
function word(path) {
  const text = printable(path);
  if (/^[\w@.\/+-]+$/.test(text)) return text;
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** The package `path` lives in, or null. No package holds another. */
const packageOf = (path, packages) => packages.find((pkg) => path.startsWith(`${pkg.dir}/`)) ?? null;

/** A file's name compared as CI's browser tests compare it, for JavaScript as well, which `nameOf` does not read. */
const plainName = (path) => nameOf(path.replace(/\.(?:js|jsx|mjs|cjs)$/, '.ts'));

/** Whether a test file has `source`'s name, or that name and a dot first. */
const isNamedFor = (test, source) => plainName(test) === plainName(source) || plainName(test).startsWith(`${plainName(source)}.`);

/** The prompt a contract suite is named by, `clean-up-a-note` for `clean-up-a-note.v25.test.ts`, which is what `test:contract` takes. */
const contractName = (file) => basename(file).replace(/(?:\.v\d+)?\.test\.[^.]+$/, '');

/** Whether `path` is a contract suite of `pkg`. */
const isContract = (path, pkg) => pkg !== null && NEVER_BY_NAME.some((dir) => path.startsWith(`${pkg.dir}/${dir}`));

/**
 * What to run for the changed paths, one line each.
 *
 * @param {object} input
 * @param {string[]} input.paths every path the change touches, deleted ones too
 * @param {() => Iterable<string>} input.files every file that exists now, tracked or not; asked only where a product path changed
 * @param {() => { name: string, dir: string }[]} input.packages the workspace packages; asked only where a product path changed
 * @returns {string[]}
 */
export function testsToRun({ paths, files, packages }) {
  const changed = [...new Set(paths)];
  const node = new Set();
  const inPackage = new Map();
  const contract = new Map();
  const e2e = new Set();
  const support = [];
  const missing = [];
  let widget = false;

  // A documentation change, or any change to a Markdown file, is held to the writing rules.
  if (changed.some((path) => isNonProduct(path) || (path.endsWith('.md') && !path.startsWith('poc/')))) {
    node.add(DOCUMENT_LIMITS);
    node.add(WRITING_RULES);
  }

  const product = changed.filter((path) => !isNonProduct(path));
  if (product.length > 0) {
    const exists = [...files()];
    const known = packages();
    const inRootGroup = (path) => packageOf(path, known) === null && ROOT_GROUP.some((dir) => path.startsWith(dir));
    const forPackage = (pkg) => {
      if (!inPackage.has(pkg.dir)) inPackage.set(pkg.dir, { pkg, tests: new Set() });
      return inPackage.get(pkg.dir).tests;
    };
    const present = new Set(exists);

    for (const path of product.filter((one) => present.has(one))) {
      if (path.startsWith('apps/android-widget/')) {
        widget = true;
        continue;
      }
      if (!SOURCE.test(path) || DECLARATION.test(path)) continue;

      if (path.startsWith(SPECS)) {
        if (TEST_FILE.test(path)) e2e.add(path);
        else support.push(path);
        continue;
      }

      // No test covers a root config or `poc/`.
      if (!path.includes('/') || path.startsWith('poc/')) continue;
      const pkg = packageOf(path, known);

      if (TEST_FILE.test(path)) {
        if (isContract(path, pkg)) {
          if (!contract.has(pkg.name)) contract.set(pkg.name, new Set());
          contract.get(pkg.name).add(contractName(path));
        } else (pkg ? forPackage(pkg) : node).add(path);
        continue;
      }

      // A source file: the test files of its name in the same package.
      const found = exists.filter(
        (other) => TEST_FILE.test(other) && packageOf(other, known) === pkg && (pkg !== null || inRootGroup(other)) && !isContract(other, pkg) && isNamedFor(other, path),
      );
      if (found.length === 0) missing.push(path);
      for (const test of found) (pkg ? forPackage(pkg) : node).add(test);
    }
  }

  const lines = [];
  for (const { pkg, tests } of [...inPackage.values()].sort((a, b) => a.pkg.dir.localeCompare(b.pkg.dir))) {
    lines.push(`pnpm --filter ${pkg.name} test ${[...tests].sort().map((test) => word(test.slice(pkg.dir.length + 1))).join(' ')}`);
  }
  if (node.size > 0) lines.push(`pnpm test:node ${[...node].sort().map(word).join(' ')}`);
  for (const [name, suites] of [...contract].sort()) lines.push(`pnpm --filter ${name} test:contract ${[...suites].sort().map(word).join(' ')}`);
  if (e2e.size > 0) lines.push(`pnpm test:e2e ${[...e2e].sort().map(word).join(' ')}`);
  for (const path of support.sort()) lines.push(`${printable(path)}: browser test support. Run the specs that use it with pnpm test:e2e <spec>.`);
  for (const path of missing.sort()) lines.push(`${printable(path)}: no test file has its name. Run the ones that cover it, by name, or write the missing test.`);
  if (widget) lines.push(`apps/android-widget: its tests run with Gradle, see ${WIDGET_DOC}.`);
  return lines;
}
