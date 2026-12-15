#!/usr/bin/env node
//
// Records a deploy as a GitHub deployment of the commit that was deployed,
// which is where scripts/deployable.mjs reads what an environment ran. The one
// GitHub makes by itself names the commit the workflow started on, `main`'s tip
// for both deploy workflows, so they switch that off (`deployment: false`) and
// every record of an environment is of what it ran.
//
//   node scripts/deployment-record.mjs start <environment> <full sha>
//     before the migration, so a deploy that stops half-way is on record;
//     writes the output `id`
//   node scripts/deployment-record.mjs success|failure <id>
//     success only once the health check has answered
//
// with GH_TOKEN (deployments: write) and DEPLOYED_URL. A call that fails fails
// its step.
//

import { appendFileSync } from 'node:fs';

import { gh } from './lib/gh.mjs';

const [action, subject, sha] = process.argv.slice(2);
const { GITHUB_REPOSITORY: repo, GITHUB_SERVER_URL: server, GITHUB_RUN_ID: run, GITHUB_OUTPUT: output, DEPLOYED_URL: url } = process.env;

const usable = (action === 'start' && /^[0-9a-f]{40}$/.test(sha ?? '')) || (['success', 'failure'].includes(action) && /^\d+$/.test(subject ?? ''));
if (!usable || !repo) {
  console.error('Usage, on a runner: node scripts/deployment-record.mjs start <environment> <full sha> | success <id> | failure <id>');
  process.exit(1);
}

const post = (path, body) => JSON.parse(gh(['api', '-X', 'POST', `repos/${repo}/${path}`, '--input', '-'], { input: JSON.stringify(body) }));
const mark = (id, state) => post(`deployments/${id}/statuses`, { state, log_url: `${server}/${repo}/actions/runs/${run}`, environment_url: url });

if (action === 'start') {
  // No contexts required and no merge: whether the commit may be deployed is already decided, and it is deployed as it is.
  const { id } = post('deployments', { ref: sha, environment: subject, auto_merge: false, required_contexts: [], production_environment: subject === 'production' });
  if (!id) throw new Error('GitHub created no deployment.');
  appendFileSync(output, `id=${id}\n`);
  mark(id, 'in_progress');
  console.log(`Recorded deployment ${id} of ${sha} to ${subject}.`);
} else {
  mark(subject, action);
  console.log(`Deployment ${subject}: ${action}.`);
}
