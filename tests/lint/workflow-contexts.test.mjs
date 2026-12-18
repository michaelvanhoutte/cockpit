//
// Unit test over every file in .github/workflows/: GitHub refuses a whole
// workflow file, and starts no run of it, when an expression uses a value that
// does not exist yet at that place, such as `runner.temp` for a whole job. No
// check on the pull request shows it. Held here are the places a workflow and a
// job evaluate before a runner exists; a step's own places are not.
//
// The table is GitHub's "Context availability":
// https://docs.github.com/en/actions/reference/workflows-and-actions/contexts
//

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

const CONTEXTS = ['github', 'needs', 'strategy', 'matrix', 'job', 'runner', 'env', 'vars', 'secrets', 'inputs', 'steps', 'jobs'];
const JOB = ['github', 'needs', 'strategy', 'matrix', 'vars', 'inputs'];
const WORKFLOW_PLACES = { env: ['github', 'secrets', 'inputs', 'vars'], concurrency: ['github', 'inputs', 'vars'], 'run-name': ['github', 'inputs', 'vars'] };
const JOB_PLACES = {
  if: ['github', 'needs', 'vars', 'inputs'],
  env: [...JOB, 'secrets'],
  strategy: ['github', 'needs', 'vars', 'inputs'],
  name: JOB,
  concurrency: JOB,
  'runs-on': JOB,
  'timeout-minutes': JOB,
  'continue-on-error': JOB,
  environment: JOB,
  with: JOB,
};

/** The contexts an expression reads: a name GitHub knows, followed by `.` or `[`, outside a quoted string and not a property of something else. */
const read = (expression) =>
  [...expression.replace(/'[^']*'/g, "''").matchAll(/(?<![\w.-])([a-z]+)(?=\s*[.[])/g)].map(([, name]) => name).filter((name) => CONTEXTS.includes(name));

function expressions(place, value) {
  if (value && typeof value === 'object') return Object.values(value).flatMap((inner) => expressions(place, inner));
  const text = String(value ?? '');
  const marked = [...text.matchAll(/\$\{\{(.*?)\}\}/gs)].map(([, inner]) => inner);
  return place === 'if' && marked.length === 0 ? [text] : marked;
}

function refused(workflow) {
  const check = (where, holder, places) =>
    Object.entries(places).flatMap(([place, allowed]) =>
      expressions(place, holder?.[place]).flatMap((expression) =>
        read(expression)
          .filter((name) => !allowed.includes(name))
          .map((name) => `${where}${place}: ${name}`),
      ),
    );
  return [
    ...check('', workflow, WORKFLOW_PLACES),
    ...Object.entries(workflow.jobs ?? {}).flatMap(([id, job]) =>
      // An environment's address may use a step's output, so only its name is held.
      check(`jobs.${id}.`, { ...job, environment: job.environment?.name ?? job.environment }, JOB_PLACES),
    ),
  ];
}

describe('Harness Monitor', () => {
  describe('GitHub starts every workflow', () => {
    const folder = new URL('../../.github/workflows/', import.meta.url);
    for (const file of readdirSync(folder).filter((name) => /\.ya?ml$/.test(name))) {
      it(`${file} reads no value before GitHub has it`, () => {
        assert.deepEqual(refused(parse(readFileSync(new URL(file, folder), 'utf8'))), []);
      });
    }

    it('finds a runner’s folder asked for by a whole job, and leaves it alone on a step', () => {
      const asked = { TEMP: '${{ runner.temp }}/error.txt' };
      assert.deepEqual(refused({ jobs: { night: { env: asked } } }), ['jobs.night.env: runner']);
      assert.deepEqual(refused({ jobs: { night: { steps: [{ env: asked }] } } }), []);
    });

    it('holds the name of an environment and not its address', () => {
      const environment = { name: '${{ env.TARGET }}', url: '${{ steps.deploy.outputs.url }}' };
      assert.deepEqual(refused({ jobs: { night: { environment } } }), ['jobs.night.environment: env']);
    });

    it('reads a condition written without the marks, and no name inside a quoted string or another value', () => {
      assert.deepEqual(refused({ jobs: { night: { if: "steps.a.outcome == 'x'" } } }), ['jobs.night.if: steps']);
      assert.deepEqual(refused({ jobs: { night: { if: "github.event.inputs.job != 'runner.temp'" } } }), []);
    });
  });
});
