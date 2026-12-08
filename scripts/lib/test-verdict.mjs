//
// What the fan-in job named `Test` (.github/workflows/ci.yml) answers for its
// runners: the required check is green only where every runner is, whatever the
// runners' own steps skipped. The counterpart of the E2E (F3) fan-in's verdict
// in scripts/lib/e2e-record.mjs, for the Test matrix's `Test (1)` to `Test (4)`.
//
// Pure: no network, no process.env, so each rule is asserted by `node --test`.
//

import { TEST_RUNNERS } from './test-shards.mjs';

/** The runner a job of the Test family is, from its name (`Test (2)`), or `null` for any other job, the fan-in included. */
const RUNNER_JOB = /^Test \((\d+)\)$/;

/** A job status GitHub reports before there is a conclusion. */
const UNFINISHED = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);

/** Each runner's result from the run's jobs (GitHub's `jobs` list): `{ index, result }`, where an unfinished job's result is its status. */
export function runnerResults(jobs) {
  return jobs.flatMap((job) => {
    const match = RUNNER_JOB.exec(job.name);
    return match ? [{ index: Number(match[1]), result: job.conclusion ?? job.status }] : [];
  });
}

/** What each runner read as, `{ index, read }` for 1 to `total`: its result, or `missing` where the jobs list does not show it. */
export function runnerReads(results, total = TEST_RUNNERS) {
  return Array.from({ length: total }, (_, at) => ({ index: at + 1, read: results.find((one) => one.index === at + 1)?.result ?? 'missing' }));
}

/** The runners among 1 to `total` that read as missing or unfinished, which the fan-in reads the jobs list again for. */
export function unsettledRunners(results, total = TEST_RUNNERS) {
  return runnerReads(results, total).filter(({ read }) => read === 'missing' || UNFINISHED.has(read)).map(({ index }) => index);
}

/**
 * What the fan-in answers for the runners: `{ ok, message }`. `results` are the
 * runners' own (runnerResults), `null` where they could not be read, and
 * `aggregate` is the matrix's own verdict (`needs.test-runner.result`), which
 * still fails the fan-in where it says so and is all there is without
 * `results`. A runner that passed or was skipped, as on a documentation-only
 * diff, is a pass; anything else is named, a timeout (which GitHub reports as a
 * failure) and a cancellation among them. A runner the jobs list does not show,
 * or shows unfinished, is unknown rather than wrong (a re-run lists only the
 * attempt's own jobs, and a conclusion can trail the matrix's), so it fails
 * only where there is no `aggregate` to say how the runners ended. With neither
 * results nor an aggregate the answer is red: a partial list is never a pass.
 */
export function testVerdict({ results, aggregate = null, total = TEST_RUNNERS }) {
  const problems = [];
  if (results === null && aggregate === null) problems.push('the runners\' results could not be read');
  if (results) {
    for (let index = 1; index <= total; index += 1) {
      const result = results.find((one) => one.index === index)?.result;
      const unknown = result === undefined || UNFINISHED.has(result);
      if (unknown) {
        if (aggregate === null) problems.push(result === undefined ? `runner ${index} has no result` : `runner ${index} ended ${result}`);
      } else if (result === 'cancelled') problems.push(`runner ${index} was cancelled`);
      else if (result === 'failure') problems.push(`runner ${index} failed`);
      else if (result !== 'success' && result !== 'skipped') problems.push(`runner ${index} ended ${result}`);
    }
  }
  if (problems.length === 0 && aggregate !== null && aggregate !== 'success' && aggregate !== 'skipped') {
    const reads = results ? `; ${runnerReads(results, total).map(({ index, read }) => `runner ${index} read as ${read}`).join(', ')}` : '';
    problems.push(`the runners ended ${aggregate}${reads}`);
  }
  return problems.length === 0 ? { ok: true, message: `All ${total} runners passed.` } : { ok: false, message: `${problems.join('; ')}.`.replace(/^./, (letter) => letter.toUpperCase()) };
}
