//
// What the CI waiter (scripts/ci-wait.mjs) decides, with every call it makes
// handed in: when a head commit's checks have settled, what the wait ended
// on, whether a pull request can be waited on at all, and the order the wait
// marks the record and writes the pull request body in ("Make the CI waiter
// write the session record back", issue 2056).
//
// **The body is written after `ci-end`, never before**, so the block it holds
// carries that wait's end. A body write that fails leaves the mark in the local
// record, where the next `body` or wait writes it.
//

/** The conclusions that do not fail a wait. */
const PASSING = ['success', 'neutral', 'skipped'];

/** How long between polls of the head commit's checks. */
export const POLL_MS = 30_000;

/** How many polls in a row may fail to be read before the wait gives up. */
export const MAX_UNREADABLE = 20;

/** A run set as a comparable list, one `name:status` per run. */
export const runKeys = (runs) => runs.map((run) => `${run.name}:${run.status}`).sort();

/**
 * Whether the wait is over: runs exist, every one is complete, the set is the one the previous poll saw (a commit's checks register as their jobs start, so a complete set can still be missing a job), and the pull request's head is still the commit waited on (GitHub's head lags a push by seconds).
 */
export function settled({ runs, previous, head, sha }) {
  if (runs.length === 0 || head !== sha || previous === null) return false;
  const keys = runKeys(runs);
  if (keys.some((key) => !key.endsWith(':completed'))) return false;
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
 * Waits for the checks of `sha`, the commit just pushed (the pull request's head until its push registers), and ends the wait. `io` supplies `readPull()` (a REST pull request), `checkRuns(sha)`, `mark(words)`, `writeBody()`, `sleep(ms)`, `now()` and `log(line)`; `record` is false for a branch that records nothing (a rules branch). Resolves to `{ code, conclusion }`: 0 green, 1 red or conflicted, 2 where the wait or the body write could not be done.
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
  if (record) await io.mark(['ci-start']);

  /** Ends the wait on `ended`: marks it, writes the body, and says which exit it is. A failed body write never turns a red exit green. */
  const finish = async (ended, code, runs = []) => {
    if (record) {
      try {
        await io.mark(['ci-end', ended]);
      } catch (error) {
        io.log(`Warning: ci-end ${ended} was not recorded (${error?.message ?? error}).`);
      }
      try {
        await io.writeBody();
      } catch (error) {
        io.log(`The wait ended ${ended}, but the pull request body was not written: ${error?.message ?? error}. Run \`node scripts/pull-request.mjs <number> body\` to write it.`);
        if (code === 0) code = 2;
      }
    }
    for (const run of runs) io.log(`${run.name}\t${run.conclusion}`);
    return { code, conclusion: ended };
  };

  let previous = null;
  let runs = [];
  let unreadable = 0;
  for (;;) {
    try {
      const pull = await io.readPull();
      const head = pull.head.sha;
      if (conflicted(pull, awaited) && runs.length === 0) {
        io.log('Conflicted: GitHub runs no checks on a conflicted pull request. Merge main in, fix the conflicts and push, then wait again.');
        return finish('cancelled', 1);
      }
      if (head !== awaited && head !== before) {
        io.log(`The pull request's head is now ${head.slice(0, 7)}, a later push than the ${awaited.slice(0, 7)} this wait is for. Wait on the latest push instead; that waiter closes the record, so this one marks nothing.`);
        return { code: 2, conclusion: null };
      }
      runs = await io.checkRuns(awaited);
      unreadable = 0;
      if (settled({ runs, previous, head, sha: awaited })) break;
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

  const ended = conclusion(runs);
  return finish(ended, ended === 'success' ? 0 : 1, runs);
}
