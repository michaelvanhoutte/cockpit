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

/** A pull request GitHub reports as conflicted gets no checks; one whose state is not yet computed (null or `unknown`) is not conflicted. */
export const conflicted = (pull) => pull.mergeable_state === 'dirty';

/**
 * Waits for the head commit's checks and ends the wait. `io` supplies `readPull()` (a REST pull request), `checkRuns(sha)`, `mark(words)`, `writeBody()`, `sleep(ms)` and `log(line)`; `record` is false for a branch that records nothing (a rules branch). Resolves to `{ code, conclusion }`: 0 green, 1 red or conflicted, 2 where the wait or the body write could not be done.
 */
export async function waitForChecks({ io, record = true }) {
  const pull = await io.readPull();
  if (conflicted(pull)) {
    io.log('Conflicted: GitHub runs no checks on a conflicted pull request. Merge main in, fix the conflicts and push, then wait again.');
    return { code: 1, conclusion: null };
  }
  const sha = pull.head.sha;
  if (record) await io.mark(['ci-start']);

  let previous = null;
  let runs = [];
  let unreadable = 0;
  for (;;) {
    try {
      runs = await io.checkRuns(sha);
      const head = (await io.readPull()).head.sha;
      unreadable = 0;
      if (settled({ runs, previous, head, sha })) break;
      previous = runKeys(runs);
    } catch (error) {
      unreadable += 1;
      io.log(`Could not read the checks (${error?.message ?? error}); retrying.`);
      if (unreadable >= MAX_UNREADABLE) {
        io.log(`Gave up after ${MAX_UNREADABLE} unreadable polls in a row.`);
        return { code: 2, conclusion: null };
      }
    }
    await io.sleep(POLL_MS);
  }

  const ended = conclusion(runs);
  let code = ended === 'success' ? 0 : 1;
  if (record) {
    await io.mark(['ci-end', ended]);
    try {
      await io.writeBody();
    } catch (error) {
      io.log(`The checks ended ${ended}, and ci-end is in the local record, but the pull request body was not written: ${error?.message ?? error}. Run \`node scripts/pull-request.mjs <number> body\` to write it.`);
      code = 2;
    }
  }
  for (const run of runs) io.log(`${run.name}\t${run.conclusion}`);
  return { code, conclusion: ended };
}
