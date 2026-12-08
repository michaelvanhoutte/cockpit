#!/usr/bin/env node
//
// The fan-in job's coverage step (.github/workflows/ci.yml, the job named
// `Test`), on `main` once every runner passed: puts the runners' coverage back
// together as one `coverage-final.json` per package, at the path each had
// before the Test job was cut into runners, so the `coverage-reports` artifact
// Test Explorer downloads is unchanged. The merge is scripts/lib/coverage-merge.mjs.
//
// Usage, after `actions/download-artifact` has fetched `coverage-reports-*` into
// TEST_COVERAGE_PARTS (default `coverage-parts`), one folder per runner, each
// holding the repository paths its runner wrote:
//   node scripts/ci-test-coverage.mjs
//
// Fails, naming the file, where a part cannot be read or merged: the step is
// advisory in the job (it runs `continue-on-error`) and nothing is uploaded after it.
//

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

import { mergeCoverageParts } from './lib/coverage-merge.mjs';

const partsDir = process.env.TEST_COVERAGE_PARTS ?? 'coverage-parts';

/** Every `coverage-final.json` under `dir`, as the path it has relative to its runner's folder, in POSIX form. */
function coverageFiles(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return coverageFiles(path, base);
    return entry.name === 'coverage-final.json' ? [{ path: relative(base, path).split(sep).join('/'), coverage: JSON.parse(readFileSync(path, 'utf8')) }] : [];
  });
}

if (!existsSync(partsDir)) {
  console.log('No runner left coverage, so there is nothing to merge.');
} else {
  const files = readdirSync(partsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) => coverageFiles(join(partsDir, entry.name)));
  const merged = mergeCoverageParts(files, (path) => console.log(`::warning::${path} was instrumented differently on two runners, so its counts were not added: the entry that hit more was kept.`));
  for (const [path, coverage] of Object.entries(merged)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(coverage));
    console.log(`${path}: ${Object.keys(coverage).length} source files.`);
  }
  if (files.length === 0) console.log('No coverage-final.json in any part.');
}
