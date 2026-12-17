//
// A Vitest reporter that writes what scripts/lib/test-record.mjs needs from one
// suite's run: every test file Vitest knows of, how each one it ran ended, and
// the tests that failed (failed-tests.mjs).
//
// Wired by scripts/ci-test.mjs through COCKPIT_TEST_REPORT (where to write) and
// COCKPIT_REPO_ROOT (what paths are relative to); without the first it does
// nothing. It never fails the run: on any error it writes no report, which the
// record shows as "no report".
//

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';

import { vitestFailedTests } from './failed-tests.mjs';

export default class RecordReporter {
  onInit(vitest) {
    this.vitest = vitest;
  }

  async onTestRunEnd(testModules) {
    const out = process.env.COCKPIT_TEST_REPORT;
    if (!out || !this.vitest) return;
    try {
      const root = process.env.COCKPIT_REPO_ROOT ?? this.vitest.config.root;
      const rel = (path) => relative(root, path).split(sep).join('/');

      const specs = await this.vitest.globTestSpecifications();
      const all = [...new Set(specs.map((spec) => rel(spec.moduleId)))];
      const ran = testModules.map((module) => ({ file: rel(module.moduleId), state: module.state() }));

      // Every test's duration beside the timeout it ran under (a test's own
      // option is resolved against the config's testTimeout by the runner), for
      // the slow-test list in test-record.mjs and the single-test limit (test-times.mjs), which
      // also needs the line each test starts on (the run is asked for it with --includeTaskLocation).
      const timings = [];
      for (const module of testModules) {
        for (const test of module.children.allTests()) {
          const duration = test.diagnostic()?.duration;
          const timeout = test.options.timeout ?? module.project.config.testTimeout ?? 5000;
          if (duration !== undefined) timings.push({ file: rel(module.moduleId), name: test.fullName, duration, timeout, line: test.location?.line ?? null });
        }
      }

      mkdirSync(dirname(out), { recursive: true });
      // The tests that failed, by name and first line of error, for the record's `failedTests`.
      writeFileSync(out, JSON.stringify({ all, ran, timings, ...vitestFailedTests(testModules, rel) }));
    } catch (error) {
      console.warn(`Test record reporter: no report written (${error.message}).`);
    }
  }
}
