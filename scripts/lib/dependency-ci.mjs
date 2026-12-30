//
// What the nightly dependency fixes ask of CI ("Find the package that breaks CI,
// leave it out and list it", issue 2421): whether a pull request's required
// checks are green, red or gave no answer, and whether `main` is red. Pure
// except for the clock and the reads, which are handed in as `io`, so the five
// answers (red, green, cancelled, missing, timed out) are asserted by
// `node --test`. Only red blames a package.
//
// The required checks are the ones branch protection names (docs/deployment.md,
// "Changing a required check"), in two lists: CI's own say whether a package is
// at fault, the rest only whether the merge may go ahead. They are read as the
// jobs of each workflow's run for the commit, which needs the workflow token's
// `actions` scope alone; the check runs endpoint would need `checks` too.
//

/** The checks of CI that branch protection requires, by their names. Several jobs may carry one name (`Test` is a runner and its fan-in). */
export const REQUIRED = ['Test', 'E2E (F3)', 'Checks'];

/** The other checks branch protection requires. Each is a job, and its workflow has the same name. */
export const MERGE_CHECKS = ['Reviews', 'Engineer approval'];

/** The workflow whose run answers. */
export const CI_WORKFLOW = 'CI';

const PASSING = new Set(['success', 'skipped', 'neutral']);

/**
 * The answer of one finished run, from its jobs.
 *
 * - red: a required check failed;
 * - none: no failure, but a required check was cancelled, timed out, is missing or did not finish;
 * - green: every required check passed (a skipped one satisfies a required check, as on GitHub).
 *
 * A failure beside a cancelled check is red, since the failure is real whatever else was cancelled.
 *
 * `solid` is for a merge: green and every job of every required name concluded `success`. GitHub lets a skipped
 * job satisfy a required check; a merge made by nobody looking does not.
 *
 * @param {{ name: string, status?: string, conclusion: string | null }[]} jobs
 * @returns {{ answer: 'green' | 'red' | 'none', detail: string, solid: boolean }}
 */
export function answerOf(jobs) {
  const failed = [];
  const other = [];
  for (const name of REQUIRED) {
    const named = (jobs ?? []).filter((job) => job.name === name);
    if (named.length === 0) {
      other.push('missing');
      continue;
    }
    if (named.some((job) => job.conclusion === 'failure')) failed.push(name);
    else if (named.some((job) => job.conclusion === 'timed_out')) other.push('timed out');
    else if (named.some((job) => job.conclusion === 'cancelled')) other.push('cancelled');
    else if (!named.every((job) => PASSING.has(job.conclusion))) other.push('not finished');
  }
  if (failed.length > 0) return { answer: 'red', detail: `${failed.join(', ')} failed`, solid: false };
  if (other.length > 0) return { answer: 'none', detail: other[0], solid: false };
  const solid = REQUIRED.every((name) => (jobs ?? []).filter((job) => job.name === name).every((job) => job.conclusion === 'success'));
  return { answer: 'green', detail: 'passed', solid };
}

/**
 * Whether `main` is red: its newest finished run of CI did not pass. A run that was cancelled is
 * not an answer (a merge that landed meanwhile replaces a waiting run, and it ends cancelled with
 * no jobs), so the one before it counts. No finished run at all is not red.
 *
 * @param {{ run_number: number, status?: string, conclusion: string | null, id?: number }[]} runs CI's runs on `main` after a push
 * @returns {{ red: boolean, run?: { id?: number, number: number } }}
 */
export function mainState(runs) {
  const answered = (runs ?? [])
    .filter((run) => run.status === undefined || run.status === 'completed')
    .filter((run) => ['success', 'failure', 'timed_out'].includes(run.conclusion))
    .sort((a, b) => b.run_number - a.run_number);
  const latest = answered[0];
  if (!latest) return { red: false };
  return { red: latest.conclusion !== 'success', run: { id: latest.id, number: latest.run_number } };
}

/**
 * The run of a workflow (CI, unless another is named) for a commit that a wait is about: the newest, past `after` attempts, and only the pull request's own.
 * A commit is public, so somebody can push the same one to a fork and open a pull request from it, which makes a newer
 * run of CI for that commit. Only a run of this repository (`repo`), for a pull request, on the branch the night
 * pushed (`branch`) answers; without either, none does.
 */
export function pickRun(runs, { after = 0, repo, branch, workflow = CI_WORKFLOW, event = 'pull_request' } = {}) {
  if (!repo || !branch) return null;
  return (runs ?? [])
    .filter((run) => run.name === workflow && run.event === event && run.head_branch === branch && run.head_repository?.full_name?.toLowerCase() === repo.toLowerCase() && (run.run_attempt ?? 1) > after)
    .sort((a, b) => Date.parse(b.created_at ?? 0) - Date.parse(a.created_at ?? 0) || (b.run_attempt ?? 1) - (a.run_attempt ?? 1))[0] ?? null;
}

const MOST_UNREADABLE = 5;

/**
 * Waits for CI's answer on a commit, for at most `limitMs`. A run that is still going at the limit,
 * or never started, is `none`: one round that never ends cannot take the night.
 *
 * @param {{
 *   io: { runs: (sha: string) => Promise<object[]>, jobs: (runId: number) => Promise<object[]>, sleep: (ms: number) => Promise<void>, now: () => number },
 *   sha: string,
 *   repo: string,
 *   branch: string,
 *   after?: number,
 *   limitMs: number,
 *   pollMs: number,
 * }} input `after` is the attempt a re-run starts from: only a later one answers
 * @returns {Promise<{ answer: 'green' | 'red' | 'none', detail: string, solid: boolean, runId?: number, attempt?: number }>}
 */
export async function waitForAnswer({ io, sha, repo, branch, after = 0, limitMs, pollMs }) {
  const start = io.now();
  let unreadable = 0;
  let seen = null;
  for (;;) {
    try {
      const run = pickRun(await io.runs(sha), { after, repo, branch });
      unreadable = 0;
      seen = run;
      if (run && run.status === 'completed') {
        const jobs = await io.jobs(run.id);
        const result = answerOf(jobs);
        const onlyCancelled = jobs.length === 0 && run.conclusion === 'cancelled';
        const detail = onlyCancelled ? 'cancelled' : result.detail;
        return { answer: onlyCancelled ? 'none' : result.answer, solid: !onlyCancelled && result.solid, detail, runId: run.id, attempt: run.run_attempt ?? 1 };
      }
    } catch (error) {
      unreadable += 1;
      if (unreadable >= MOST_UNREADABLE) throw error;
    }
    if (io.now() - start >= limitMs) return { answer: 'none', detail: seen ? 'never ended' : 'missing', solid: false, runId: seen?.id, attempt: seen?.run_attempt ?? 1 };
    await io.sleep(pollMs);
  }
}

/**
 * Waits until the checks of `MERGE_CHECKS` have finished on a commit, for at most `limitMs`, and says
 * whether each passed. The same finished runs have to be seen twice in a row: making a pull request ready
 * starts the approval again, and for a moment only the older run is listed.
 *
 * @param {{ io: object, sha: string, repo: string, branch: string, limitMs: number, pollMs: number }} input `io` as for `waitForAnswer`
 * @returns {Promise<{ passed: true } | { passed: false, name: string, detail: 'failed' | 'missing' | 'not finished' }>} the first check that did not pass
 */
export async function waitForMergeChecks({ io, sha, repo, branch, limitMs, pollMs }) {
  const start = io.now();
  let unreadable = 0;
  let previous = null;
  let found = [];
  for (;;) {
    try {
      const runs = await io.runs(sha);
      found = MERGE_CHECKS.map((name) => ({ name, run: pickRun(runs, { repo, branch, workflow: name, event: 'pull_request_target' }) }));
      const finished = found.every(({ run }) => run?.status === 'completed');
      const key = finished ? found.map(({ run }) => `${run.id}:${run.run_attempt ?? 1}`).join() : null;
      if (finished && key === previous) {
        for (const { name, run } of found) {
          const named = (await io.jobs(run.id)).filter((job) => job.name === name);
          if (named.length === 0 || named.some((job) => job.conclusion !== 'success')) return { passed: false, name, detail: 'failed' };
        }
        return { passed: true };
      }
      previous = key;
      unreadable = 0;
    } catch (error) {
      unreadable += 1;
      if (unreadable >= MOST_UNREADABLE) throw error;
    }
    if (io.now() - start >= limitMs) {
      const late = found.find(({ run }) => run?.status !== 'completed') ?? { name: MERGE_CHECKS[0] };
      return { passed: false, name: late.name, detail: late.run === null ? 'missing' : 'not finished' };
    }
    await io.sleep(pollMs);
  }
}
