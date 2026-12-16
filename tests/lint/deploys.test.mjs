//
// Unit test over .github/workflows: the two deploys ask scripts/deployable.mjs
// before they touch an environment, and deploy the commit it answered with
// ("Tests: staging and production deploys spend over 20 minutes repeating tests
// that already ran: deploy only what passed, without running them again", issue
// 2356). The rules themselves are asserted in scripts/lib/deployable.test.mjs.
// Here for the reason main-run.test.mjs gives.
//

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

const workflow = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8'));
const staging = workflow('deploy-staging.yml');
const production = workflow('deploy-production.yml');

const DEPLOYS = [
  { environment: 'staging', job: staging.jobs.staging },
  { environment: 'production', job: production.jobs.production },
];

/** Where the one step of `job` that matches is, by what it runs or the command it gives Wrangler. */
function at(job, pattern) {
  const found = job.steps.flatMap((step, index) => (pattern.test(`${step.run ?? ''}${step.with?.command ?? ''}`) ? [index] : []));
  assert.equal(found.length, 1, `one step matches ${pattern}`);
  return found[0];
}

describe('Harness Monitor', () => {
  for (const { environment, job } of DEPLOYS) {
    describe(`a deploy to ${environment} puts there only the commit that was decided`, () => {
      it('decides, checks that commit out, and only then migrates, deploys and checks the health', () => {
        const order = [
          at(job, /cp -R scripts "\$RUNNER_TEMP\/deploy-scripts"/),
          at(job, new RegExp(`deploy-scripts/deployable\\.mjs" ${environment}$`)),
          at(job, /git checkout --quiet --detach "\$SHA"/),
          at(job, new RegExp(`deployment-record\\.mjs" start ${environment} "\\$SHA"`)),
          at(job, /d1 migrations apply/),
          at(job, /^deploy --env/),
          at(job, /health-check\.mjs/),
          at(job, /deployment-record\.mjs" success/),
        ];
        assert.deepEqual(order, [...order].sort((a, b) => a - b));
      });

      it('lets no step before the last record carry on after a refusal or a failure', () => {
        const last = at(job, /deployment-record\.mjs" success/);
        for (const step of job.steps.slice(0, last + 1)) {
          assert.equal(step['continue-on-error'], undefined, step.name);
          assert.equal(step.if, undefined, step.name);
        }
      });

      it('takes the commit from the decision, never the one github.sha names', () => {
        for (const step of job.steps) {
          if (step.env?.SHA) assert.equal(step.env.SHA, '${{ steps.decide.outputs.sha }}');
        }
        assert.doesNotMatch(JSON.stringify(job), /github\.sha|GITHUB_SHA/);
      });

      it('switches off the record GitHub makes by itself, which names the tip of main', () => {
        assert.deepEqual(job.environment, { name: environment, deployment: false });
      });
    });
  }

  describe('a deploy starts only for main', () => {
    it('follows a finished run of CI on main for a push to this repository, and no cancelled one', () => {
      assert.deepEqual(staging.on.workflow_run, { workflows: ['CI'], types: ['completed'], branches: ['main'] });
      const rule = staging.jobs.decide.if;
      assert.match(rule, /github\.event\.workflow_run\.event == 'push'/);
      assert.match(rule, /github\.event\.workflow_run\.head_branch == 'main'/);
      assert.match(rule, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
      assert.match(rule, /github\.event\.workflow_run\.conclusion != 'cancelled'/);
    });

    it('is started by hand from main alone, so no branch brings its own rules to the secrets', () => {
      assert.match(staging.jobs.decide.if, /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
      assert.equal(production.jobs.production.if, "${{ github.ref == 'refs/heads/main' }}");
      assert.deepEqual(Object.keys(production.on), ['workflow_dispatch']);
    });
  });

  describe('deploys run one at a time, and only a commit that may be deployed waits', () => {
    it('queues the staging job alone, so a red run of CI never replaces a waiting deploy', () => {
      assert.equal(staging.concurrency, undefined);
      assert.equal(staging.jobs.decide.concurrency, undefined);
      assert.deepEqual(staging.jobs.staging.concurrency, { group: 'deploy-staging', 'cancel-in-progress': false });
      assert.equal(staging.jobs.staging.needs, 'decide');
      assert.equal(staging.jobs.staging.if, "${{ needs.decide.outputs.deploy == 'true' }}");
    });

    it('never cancels a promotion under way', () => {
      assert.deepEqual(production.concurrency, { group: 'deploy-production', 'cancel-in-progress': false });
    });
  });
});
