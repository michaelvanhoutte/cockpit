//
// Unit test over .github/workflows: a run of CI on `main` always finishes and
// publishes nothing, and what follows it runs on its own, only for `main`'s own
// pushes ("Tests: main's full run is cancelled by the next merge and goes red
// when a report cannot be published: let it always finish, and publish
// separately", issue 2353).
// What GitHub does with a workflow can be seen only on GitHub, so what a test
// can hold is the file that asks for it. Here rather than in scripts/lib/,
// whose tests run before the install, because it reads the files with `yaml`.
//

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

const workflow = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8'));
const ci = workflow('ci.yml');
const after = workflow('main-after-ci.yml');
const nightly = workflow('nightly.yml');

/** A job as text, so a rule can look for a thing wherever the job keeps it. */
const text = (job) => JSON.stringify(job);

/** The `if:` as one line with its `${{ }}` removed, for a rule about what it compares. */
const condition = (job) => String(job.if ?? '').replace(/^\$\{\{\s*|\s*\}\}$/g, '');

describe('Harness Monitor', () => {
  describe('a run of CI on main is never cancelled by a newer one, and a pull request is', () => {
    it('cancels a run in progress only for a pull request', () => {
      assert.match(String(ci.concurrency['cancel-in-progress']), /^\$\{\{\s*github\.event_name\s*==\s*'pull_request'\s*\}\}$/);
    });

    it('queues runs of one branch or pull request in one group, so a waiting run is replaced by the newest', () => {
      assert.equal(ci.concurrency.group, 'ci-${{ github.ref }}');
    });
  });

  describe('no publishing job is part of the CI run', () => {
    it('calls no reusable workflow', () => {
      for (const [id, job] of Object.entries(ci.jobs)) assert.equal(job.uses, undefined, `${id} calls ${job.uses}`);
    });

    it('holds no right to publish a page, at the workflow or in any job', () => {
      for (const where of [ci.permissions ?? {}, ...Object.values(ci.jobs).map((job) => job.permissions ?? {})]) {
        assert.notEqual(where.pages, 'write');
        assert.notEqual(where['id-token'], 'write');
        assert.notEqual(where.contents, 'write');
      }
    });

    it('uses no Pages action and names no Pages environment', () => {
      for (const [id, job] of Object.entries(ci.jobs)) {
        assert.doesNotMatch(text(job), /deploy-pages|upload-pages-artifact|configure-pages|github-pages|publish\.yml/, id);
      }
    });

    it('holds no write key of the Harness Monitor, which only a workflow on its own run of main may', () => {
      assert.doesNotMatch(JSON.stringify(ci), /HARNESS_WRITE_KEY/);
    });
  });

  describe('what follows a run of CI on main starts when CI completes, for main only', () => {
    it('is started by a completed run of CI on main and by nothing else', () => {
      assert.deepEqual(Object.keys(after.on), ['workflow_run']);
      assert.deepEqual(after.on.workflow_run, { workflows: ['CI'], types: ['completed'], branches: ['main'] });
    });

    it('starts every job only for a push to main of this repository, and not for a cancelled run', () => {
      assert.ok(Object.keys(after.jobs).length > 0);
      for (const [id, job] of Object.entries(after.jobs)) {
        const rule = condition(job);
        assert.match(rule, /github\.event\.workflow_run\.event == 'push'/, id);
        assert.match(rule, /github\.event\.workflow_run\.head_branch == 'main'/, id);
        assert.match(rule, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/, id);
        assert.match(rule, /github\.event\.workflow_run\.conclusion != 'cancelled'/, id);
      }
    });

    it('carries the three jobs that left CI, publishing through publish.yml', () => {
      assert.deepEqual(Object.keys(after.jobs).sort(), ['pages', 'stability', 'tests-snapshot']);
      assert.equal(after.jobs.pages.uses, './.github/workflows/publish.yml');
    });

    it('fails on its own when a send or the publish fails, as no job is advisory', () => {
      for (const [id, job] of Object.entries(after.jobs)) assert.equal(job['continue-on-error'], undefined, id);
    });

    it('reads the commit CI tested off the event, never the default branch tip that github.sha is here', () => {
      for (const [id, job] of Object.entries(after.jobs)) assert.doesNotMatch(text(job), /github\.sha|GITHUB_SHA/, id);
      assert.match(text(after.jobs['tests-snapshot']), /github\.event\.workflow_run\.head_sha/);
    });

    it('checks out the default branch, so no pull request or fork code runs beside the write key', () => {
      for (const job of Object.values(after.jobs)) {
        for (const step of job.steps ?? []) {
          if (!String(step.uses ?? '').startsWith('actions/checkout')) continue;
          assert.equal(step.with.ref, '${{ github.event.repository.default_branch }}');
        }
      }
    });

    it('grants no scope at the workflow, and each job only reads, publishing aside', () => {
      assert.deepEqual(after.permissions, {});
      for (const [id, job] of Object.entries(after.jobs)) {
        for (const [scope, level] of Object.entries(job.permissions ?? {})) {
          if (id === 'pages' && (scope === 'pages' || scope === 'id-token')) continue;
          assert.equal(level, 'read', `${id} ${scope}`);
        }
      }
    });

    it('leaves the nightly run publishing as it did', () => {
      assert.equal(nightly.jobs.publish.uses, './.github/workflows/publish.yml');
    });
  });

  describe('a red run on main writes what could have broken it', () => {
    const summary = ci.jobs['red-run-summary'];

    it('runs on a push to main only, and only where a job failed', () => {
      assert.ok(summary, 'ci.yml has a red-run-summary job');
      assert.match(summary.if, /failure\(\)/);
      assert.match(summary.if, /github\.event_name == 'push'/);
      assert.match(summary.if, /github\.ref == 'refs\/heads\/main'/);
    });

    it('waits for every job that can turn the run red', () => {
      const others = Object.keys(ci.jobs).filter((id) => id !== 'red-run-summary' && !['test-runner', 'e2e'].includes(id));
      assert.deepEqual([...summary.needs].sort(), others.sort());
    });

    it('never changes the run result, and only reads', () => {
      assert.equal(summary['continue-on-error'], true);
      for (const level of Object.values(summary.permissions)) assert.equal(level, 'read');
    });
  });
});
