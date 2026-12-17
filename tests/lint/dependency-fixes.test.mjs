//
// Unit test over .github/workflows/dependency-fixes.yml: the nightly dependency
// fixes never run package code, never run twice at once, and read the key of the
// GitHub App that opens the pull request only on `main` ("Open one pull request
// a night with every fix that can be applied, and list the rest", issue 2420).
// What GitHub does with a workflow can be seen only on GitHub, so what a test
// can hold is the file that asks for it. Here rather than in scripts/lib/,
// whose tests run before the install, because it reads the file with `yaml`.
//

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../.github/workflows/dependency-fixes.yml', import.meta.url), 'utf8'));
const job = workflow.jobs.fixes;
const steps = job.steps.map((step) => `${step.uses ?? ''} ${step.run ?? ''}`);

describe('Harness Monitor', () => {
  describe('the nightly dependency fixes run no package code', () => {
    it('uses neither the shared setup nor an install', () => {
      assert.ok(!steps.some((step) => /\.github\/actions\/setup|pnpm install|npm (ci|install)|pnpm run|pnpm exec|npx/.test(step)));
    });

    it('lets pnpm only resolve, with no scripts run', () => {
      const script = readFileSync(new URL('../../scripts/dependency-fixes.mjs', import.meta.url), 'utf8');
      assert.match(script, /'--lockfile-only', '--ignore-scripts'/);
    });
  });

  describe('a second run of the nightly dependency fixes waits for the first', () => {
    it('queues and never cancels one that is writing', () => {
      assert.equal(workflow.concurrency.group, 'dependency-fixes');
      assert.equal(workflow.concurrency['cancel-in-progress'], false);
    });
  });

  describe('the key of the GitHub App is read on main only', () => {
    it('runs in the environment that only main may use, and only on main', () => {
      assert.equal(job.environment, 'dependency-fixes');
      assert.match(String(job.if), /github\.ref == 'refs\/heads\/main'/);
    });

    it('asks nothing of the workflow token beyond reading alerts and writing the issue', () => {
      assert.deepEqual(workflow.permissions, {});
      assert.deepEqual(job.permissions, { contents: 'read', issues: 'write', 'vulnerability-alerts': 'read' });
    });

    it('puts the App’s token in no address and gives it only what the job uses', () => {
      assert.ok(!steps.some((step) => /x-access-token|remote set-url/.test(step)));
      const app = job.steps.find((step) => step.id === 'app');
      assert.deepEqual(Object.keys(app.with).filter((key) => key.startsWith('permission-')).sort(), ['permission-contents', 'permission-pull-requests']);
    });

    it('gives the workflow token to the two steps that write the issue and read the alerts, not to the whole job', () => {
      assert.ok(!Object.keys(job.env ?? {}).includes('GITHUB_TOKEN'));
      const holders = job.steps.filter((step) => step.env?.GITHUB_TOKEN).map((step) => step.name);
      assert.equal(holders.length, 2);
    });

    it('says which step failed without the App’s token, and without reading what the failure step does not need', () => {
      const failed = job.steps.find((step) => /--failed/.test(step.run ?? ''));
      assert.ok(!JSON.stringify(failed.env).includes('steps.app.outputs'));
      assert.deepEqual(Object.keys(failed.env).sort(), ['GITHUB_TOKEN', 'SETUP_OUTCOME', 'TOKEN_OUTCOME']);
    });

    it('checks the setup before it asks for the token, so a missing key is said and not a stack trace', () => {
      const order = job.steps.map((step) => step.uses ?? step.run ?? '');
      assert.ok(order.findIndex((step) => step.includes('--check-setup')) < order.findIndex((step) => step.includes('create-github-app-token')));
    });
  });
});
