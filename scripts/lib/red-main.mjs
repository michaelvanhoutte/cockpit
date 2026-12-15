//
// What a red run of CI on `main` writes into its job summary ("Tests: main's
// full run is cancelled by the next merge and goes red when a report cannot be
// published: let it always finish, and publish separately", issue 2353): the pull requests merged
// since the last green run, which are the candidates for what broke it, and what
// failed, the tests where a record names them and the jobs and steps where it
// does not (a type error, a lint finding, a timeout). A candidate list is
// what a run of `main` can give; it does not run again to find the culprit.
//
// Pure: runs, commits, jobs and records in, Markdown out, no API and no
// filesystem, so each rule is asserted by `node --test`. scripts/ci-red-main.mjs
// reads the API and the records and writes what this renders.
//

/** The most failed tests the summary lists; the record already caps at fifty. */
const MOST_TESTS = 30;

/** One line of plain text: newlines and the characters that would open Markdown structure are flattened. */
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The seven-character form of a commit. */
export const shortSha = (sha) => String(sha ?? '').slice(0, 7);

/**
 * The newest green run of CI on `main` that is older than `current`, or `null`.
 * Older is by run number, which a re-run keeps: a re-run of an old commit is
 * older than a newer green and must not take that green as its base. A run that
 * is red, cancelled or still running is never the base, and neither is one
 * that is not a push to `main`.
 *
 * @param {{ run_number: number, conclusion: string|null, event?: string, head_branch?: string }[]} runs
 * @param {{ run_number: number }} current
 */
export function lastGreenRun(runs, current) {
  let best = null;
  for (const run of runs ?? []) {
    if (run.conclusion !== 'success') continue;
    if (run.event !== undefined && run.event !== 'push') continue;
    if (run.head_branch !== undefined && run.head_branch !== 'main') continue;
    if (!(run.run_number < current.run_number)) continue;
    if (best === null || run.run_number > best.run_number) best = run;
  }
  return best;
}

/**
 * The merges since the last green run, oldest first, each one pull request or,
 * where the commit has none, the commit. A pull request that several commits
 * came in on is named once. `pulls` is `null` where the lookup failed, which
 * is said rather than read as a commit with no pull request.
 *
 * @param {{ sha: string, message?: string, pulls?: { number: number, title: string }[] | null }[]} commits as `compare` lists them, oldest first
 * @returns {({ pull: { number: number, title: string }, sha: string } | { commit: string, title: string, unread: boolean })[]}
 */
export function mergesSince(commits) {
  const seen = new Set();
  const merges = [];
  for (const commit of commits ?? []) {
    const pulls = (commit.pulls ?? []).filter((pull) => Number.isSafeInteger(pull?.number));
    if (pulls.length === 0) {
      merges.push({ commit: commit.sha, title: oneLine(String(commit.message ?? '').split('\n')[0]), unread: commit.pulls === null });
      continue;
    }
    for (const pull of pulls) {
      if (seen.has(pull.number)) continue;
      seen.add(pull.number);
      merges.push({ pull: { number: pull.number, title: oneLine(pull.title) }, sha: commit.sha });
    }
  }
  return merges;
}

/**
 * The jobs of a run that failed, each with the first step that did, for a
 * failure that names no test.
 *
 * @param {{ name: string, conclusion: string|null, steps?: { name: string, conclusion: string|null }[] }[]} jobs
 */
export function failedJobs(jobs) {
  return (jobs ?? [])
    .filter((job) => job.conclusion === 'failure' || job.conclusion === 'timed_out')
    .map((job) => ({
      name: job.name,
      timedOut: job.conclusion === 'timed_out',
      step: (job.steps ?? []).find((step) => step.conclusion === 'failure' || step.conclusion === 'timed_out')?.name ?? null,
    }));
}

/** The failed tests of several merged records, those named by file and name, listed once each. */
export function namedTests(records) {
  const once = new Map();
  let more = 0;
  for (const record of records ?? []) {
    for (const test of Array.isArray(record?.failedTests) ? record.failedTests : []) {
      if (typeof test?.file !== 'string' || typeof test?.name !== 'string') continue;
      once.set(`${test.file}|${test.project ?? ''}|${test.name}`, test);
    }
    if (Number.isSafeInteger(record?.failedTestsMore) && record.failedTestsMore > 0) more += record.failedTestsMore;
  }
  return { tests: [...once.values()], more };
}

const runText = (run) => `run ${run.run_number} at ${shortSha(run.head_sha)}`;

/**
 * The summary, as Markdown.
 *
 * `baseline` is what was found of the last green run: `{ run }` for a run found,
 * `{ none: true }` when the runs read held none older than this one, and
 * `{ error }` for a read that failed. `merges` is `mergesSince`' answer, or
 * `null` where there was no base to compare to or the comparison failed (said
 * in `mergesNote`). The summary never states a verdict about the run; the
 * run's own result stands.
 *
 * @param {{
 *   run: { run_number: number, head_sha: string },
 *   baseline: { run: { run_number: number, head_sha: string } } | { none: true, read?: number } | { error: string },
 *   merges: ReturnType<typeof mergesSince> | null,
 *   mergesNote?: string,
 *   jobs: ReturnType<typeof failedJobs>,
 *   tests: ReturnType<typeof namedTests>,
 * }} input
 */
export function renderRedMain({ run, baseline, merges, mergesNote, jobs, tests }) {
  const lines = ['## main is red: what could have broken it', ''];

  if ('run' in baseline) {
    lines.push(`This is ${runText(run)}. The last green run before it is ${runText(baseline.run)}.`, '');
  } else if ('none' in baseline) {
    lines.push(`This is ${runText(run)}. No earlier green run of CI on main could be found among the ${baseline.read ?? 0} completed runs read, so the merges that could have broken it are not named.`, '');
  } else {
    lines.push(`This is ${runText(run)}. The last green run could not be found (${oneLine(baseline.error)}), so the merges that could have broken it are not named.`, '');
  }

  if (merges !== null) {
    lines.push(`### Merged since the last green run (${merges.length})`, '');
    if (merges.length === 0) lines.push('No commit between the two runs was listed.');
    for (const merge of merges) {
      if ('pull' in merge) lines.push(`- #${merge.pull.number} ${merge.pull.title} (${shortSha(merge.sha)})`);
      else lines.push(`- Commit ${shortSha(merge.commit)} ${merge.title} (${merge.unread ? 'its pull request could not be read' : 'no pull request'})`);
    }
    if (mergesNote) lines.push('', mergesNote);
    lines.push('');
  } else if (mergesNote) {
    lines.push(mergesNote, '');
  }

  lines.push('### What failed', '');
  if (tests.tests.length > 0) {
    lines.push('Failed tests:', '');
    for (const test of tests.tests.slice(0, MOST_TESTS)) {
      const where = test.project ? ` [${test.project}]` : '';
      const error = test.error ? `: ${oneLine(test.error)}` : '';
      lines.push(`- ${test.file} > ${oneLine(test.name)}${where}${error}`);
    }
    const left = tests.tests.length - Math.min(tests.tests.length, MOST_TESTS) + tests.more;
    if (left > 0) lines.push(`- and ${left} more`);
    lines.push('');
  } else if (tests.more > 0) {
    lines.push(`${tests.more} failed tests were counted and none was named.`, '');
  } else {
    lines.push('No failed test was recorded.', '');
  }
  if (jobs.length > 0) {
    lines.push('Failed jobs:', '');
    for (const job of jobs) {
      const step = job.step ? `, at the step "${oneLine(job.step)}"` : '';
      lines.push(`- ${oneLine(job.name)}${job.timedOut ? ' (timed out)' : ''}${step}`);
    }
  } else {
    lines.push('No failed job could be read from the run.');
  }
  lines.push('');
  return `${lines.join('\n')}`;
}
