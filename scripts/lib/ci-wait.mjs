//
// What the CI waiter (scripts/ci-wait.mjs) decides, with every call it makes
// handed in: when a head commit's checks have settled, what the wait ended
// on, whether a pull request can be waited on at all, and the order the wait
// marks the record and writes the pull request body in ("Make the CI waiter
// write the session record back", issue 2056).
//
// **The body is written before the wait and again after `ci-end`.** The first
// gives the `Reviews` check the record it judges, the second adds that wait's
// end. Each write starts `Reviews` again, so its result counts only once it
// started after the last write. A body write that fails leaves the marks in the
// local record, where the next `body` or wait writes them.
//

/** The conclusions that do not fail a wait. */
const PASSING = ['success', 'neutral', 'skipped'];

/** How long between polls of the head commit's checks. */
export const POLL_MS = 30_000;

/** How many polls in a row may fail to be read before the wait gives up. */
export const MAX_UNREADABLE = 20;

/** The check that reads the session record, and starts again when the description changes (.github/workflows/reviews.yml). */
const REVIEWS = 'Reviews';

/** The jobs of the check that waits for the engineer (.github/workflows/engineer-approval.yml), and the one that holds their button. */
const ASK = 'Ask the engineer';
const APPROVAL = ['What needs approval', ASK, 'Engineer approval'];

/** How long `Reviews` may take to come back after the last write before the wait gives up on it. */
export const REVIEWS_LIMIT_MS = 10 * 60_000;

/** The runs that count: of each name, those of the suite that holds its newest run. A check started again on the same commit gets a suite of its own, and the older result stays listed beside it. The approval's jobs count as one name, since its last job is not listed until the engineer answers and the older one would stand in for it. */
export function newestRuns(runs) {
  const key = (run) => (APPROVAL.includes(run.name) ? ASK : run.name);
  const newest = new Map();
  for (const run of runs) if (!(newest.get(key(run))?.id >= run.id)) newest.set(key(run), run);
  return runs.filter((run) => run.suite === newest.get(key(run)).suite);
}

/** The job that waits for the engineer's click, where one does. */
const waitingForEngineer = (runs) => runs.find((run) => run.name === ASK && run.status === 'waiting');

/** Whether `Reviews` read the description written at `written` (GitHub's clock). True where nothing was written, or where the commit has no such check. */
export function reviewsReadIt(runs, written) {
  if (written === null) return true;
  return runs.filter((run) => run.name === REVIEWS).every((run) => Date.parse(run.startedAt) >= Date.parse(written));
}

/** Whether CI has started on the commit. `Reviews` and the approval do not say so: GitHub runs them on a conflicted pull request too, and they can finish before CI's jobs are listed. */
const ciStarted = (runs) => runs.some((run) => run.name !== REVIEWS && !APPROVAL.includes(run.name));

/** A run set as a comparable list, one `name:status` per run. */
export const runKeys = (runs) => runs.map((run) => `${run.name}:${run.status}`).sort();

/**
 * Whether the wait is over: CI has started, every run is complete or waits for the engineer, the set is the one the previous poll saw (a commit's checks register as their jobs start, so a complete set can still be missing a job), and the pull request's head is still the commit waited on (GitHub's head lags a push by seconds).
 */
export function settled({ runs, previous, head, sha }) {
  if (!ciStarted(runs) || head !== sha || previous === null) return false;
  const keys = runKeys(runs);
  if (keys.some((key) => !key.endsWith(':completed') && key !== `${ASK}:waiting`)) return false;
  return keys.length === previous.length && keys.every((key, index) => key === previous[index]);
}

/** What `ci-end` carries: the first conclusion that is not success, neutral or skipped, else success. */
export function conclusion(runs) {
  return runs.map((run) => run.conclusion).find((one) => !PASSING.includes(one)) ?? 'success';
}

/** A pull request GitHub reports as conflicted gets no checks; one whose state is not yet computed (null or `unknown`) is not conflicted. Where `sha` is given, only a state read on that head counts: right after a push, `dirty` can still be the old head's. */
export const conflicted = (pull, sha) => pull.mergeable_state === 'dirty' && (sha === undefined || pull.head.sha === sha);

/** How long a wait may last before it gives up, unless the caller sets another. */
export const LIMIT_MS = 90 * 60_000;

/**
 * Waits for the checks of `sha`, the commit just pushed (the pull request's head until its push registers), and ends the wait. `io` supplies `readPull()` (a REST pull request), `checkRuns(sha)` (`{ id, suite, name, status, conclusion, startedAt, url }` each), `mark(words)`, `writeBody()` (when GitHub took the write, or `null` where the body already held the record), `sleep(ms)`, `now()` and `log(line)`; `record` is false for a branch that records nothing (a rules branch). Resolves to `{ code, conclusion }`: 0 green, 1 red or conflicted, 2 where the wait or the body write could not be done, 3 where everything passed and only the engineer's approval is left.
 *
 * `ci-start` is marked after the first successful read, and every way out after it but one marks `ci-end` (`cancelled` for a refusal or unreadable polls, `timed_out` for the limit; a superseding push marks nothing, since the newer waiter closes the record and a `ci-end` here would consume its `ci-start`) so the record never holds a start with no end.
 */
export async function waitForChecks({ io, record = true, sha, limitMs = LIMIT_MS }) {
  const first = await io.readPull();
  if (conflicted(first, sha)) {
    io.log('Conflicted: GitHub runs no checks on a conflicted pull request. Merge main in, fix the conflicts and push, then wait again.');
    return { code: 1, conclusion: null };
  }
  const awaited = sha ?? first.head.sha;
  const before = first.head.sha;
  const started = io.now();
  let written = null;
  if (record) {
    await io.mark(['ci-start']);
    try {
      written = await io.writeBody();
    } catch (error) {
      io.log(`Warning: the record was not written before the wait (${error?.message ?? error}), so Reviews may judge an older one.`);
    }
  }

  /** Ends the wait on `ended`: marks it, writes the body, and says which exit it is. A failed body write never turns a red exit green. */
  const finish = async (ended, code, runs = []) => {
    let rewritten = null;
    if (record) {
      try {
        await io.mark(['ci-end', ended]);
      } catch (error) {
        io.log(`Warning: ci-end ${ended} was not recorded (${error?.message ?? error}).`);
      }
      try {
        rewritten = await io.writeBody();
      } catch (error) {
        io.log(`The wait ended ${ended}, but the pull request body was not written: ${error?.message ?? error}. Run \`node scripts/pull-request.mjs <number> body\` to write it.`);
        if (code !== 1) code = 2;
      }
    }
    for (const run of runs) io.log(`${run.name}\t${run.conclusion ?? run.status}`);
    return { code, conclusion: ended, written: rewritten };
  };

  /** Waits for the `Reviews` result the last write started, and gives the exit it leaves. */
  const lastReviews = async (code, rewritten) => {
    const from = io.now();
    for (;;) {
      try {
        const reviews = newestRuns(await io.checkRuns(awaited)).filter((run) => run.name === REVIEWS);
        if (reviews.every((run) => run.status === 'completed') && reviewsReadIt(reviews, rewritten)) {
          for (const run of reviews) io.log(`${run.name}\t${run.conclusion}, on the final record`);
          return conclusion(reviews) === 'success' ? code : 1;
        }
      } catch (error) {
        io.log(`Could not read the checks (${error?.message ?? error}); retrying.`);
      }
      if (io.now() - from >= REVIEWS_LIMIT_MS) {
        io.log(`Gave up: Reviews had not judged the final record after ${Math.round(REVIEWS_LIMIT_MS / 60_000)} minutes. Run the wait again.`);
        return code === 1 ? 1 : 2;
      }
      await io.sleep(POLL_MS);
    }
  };

  let previous = null;
  let runs = [];
  let unreadable = 0;
  for (;;) {
    try {
      const pull = await io.readPull();
      const head = pull.head.sha;
      if (conflicted(pull, awaited) && !ciStarted(runs)) {
        io.log('Conflicted: GitHub runs no checks on a conflicted pull request. Merge main in, fix the conflicts and push, then wait again.');
        return finish('cancelled', 1);
      }
      if (head !== awaited && head !== before) {
        io.log(`The pull request's head is now ${head.slice(0, 7)}, a later push than the ${awaited.slice(0, 7)} this wait is for. Wait on the latest push instead; that waiter closes the record, so this one marks nothing.`);
        return { code: 2, conclusion: null };
      }
      runs = newestRuns(await io.checkRuns(awaited));
      unreadable = 0;
      if (settled({ runs, previous, head, sha: awaited }) && reviewsReadIt(runs, written)) break;
      previous = runKeys(runs);
    } catch (error) {
      unreadable += 1;
      io.log(`Could not read the checks (${error?.message ?? error}); retrying.`);
      if (unreadable >= MAX_UNREADABLE) {
        io.log(`Gave up after ${MAX_UNREADABLE} unreadable polls in a row.`);
        return finish('cancelled', 2, runs);
      }
    }
    if (io.now() - started >= limitMs) {
      io.log(`Gave up: the checks had not settled after ${Math.round(limitMs / 60_000)} minutes.`);
      return finish('timed_out', 2, runs);
    }
    await io.sleep(POLL_MS);
  }

  const pending = waitingForEngineer(runs);
  const ended = conclusion(runs.filter((run) => run !== pending));
  const { code: exit, written: rewritten } = await finish(ended, ended !== 'success' ? 1 : pending ? 3 : 0, runs);
  const code = rewritten === null ? exit : await lastReviews(exit, rewritten);
  if (code === 3) io.log(`Waiting for the engineer: everything else passed. They approve it at ${pending.url.replace(/\/job\/.*$/, '')}`);
  return { code, conclusion: ended };
}
