//
// The decisions scripts/e2e-stack.mjs makes before it starts anything: is the
// database template still current, is the port ours to take, is the Worker
// actually up. They live here rather than in the script because the script is
// procedural top to bottom — importing it starts a stack — and these are the
// parts worth testing without one.
//

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * How long the walks' web server keeps an idle connection open: longer than a
 * run. Node closes one after 5 seconds by default (plus 1), and a walk that
 * sends a command at that moment gets "socket hang up".
 */
export const WALK_KEEP_ALIVE_MS = 3 * 60 * 60 * 1000;

/**
 * The port the Worker itself listens on behind `wrangler dev`, read from
 * Wrangler's log, or null where the log does not name it yet. The last one named
 * is the live one.
 *
 * The walks go there rather than to Wrangler's own port, because Wrangler's
 * proxy keeps connections to the Worker open between requests and both ends drop
 * one idle for 5 seconds: a request sent at that moment is answered 500 "Network
 * connection lost." (cloudflare/workers-sdk#14641, open). Vite opens a
 * connection per request, so none is ever idle.
 */
export function workerPortIn(log) {
  const port = [...log.matchAll(/"userWorkerUrl":\{[^}]*"port":"(\d+)"/g)].at(-1)?.[1];
  return port ? Number(port) : null;
}

/**
 * `workerPortIn`, waiting for the log to be written. It throws rather than
 * falling back to Wrangler's port, which would bring the lost connections back
 * unseen. `readLog` answers null while there is no log.
 */
export async function waitForWorkerPort(readLog, options = {}) {
  const { delayMs = 100, timeoutMs = 10_000, now = Date.now } = options;
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    const port = workerPortIn(readLog() ?? '');
    if (port) return port;
    await delay(delayMs);
  }
  throw new Error("Wrangler's log does not name the port the test API's Worker listens on (workerPortIn, scripts/lib/stack.mjs)");
}

/** What the walks' Vite is started with: the Worker to proxy to, and the idle limit (apps/web/vite.config.ts). */
export function walkWebServerEnv(apiPort) {
  return {
    COCKPIT_API_ORIGIN: `http://127.0.0.1:${apiPort}`,
    COCKPIT_KEEP_ALIVE_MS: String(WALK_KEEP_ALIVE_MS),
  };
}

/**
 * What the test database template was built from: every migration, by name and
 * content, plus the seed. Any change produces a different digest and therefore
 * a rebuild — the failure this avoids is a template that predates a migration,
 * where every test fails against a schema that has not existed for weeks.
 */
export function schemaDigest(apiDir) {
  const hash = createHash('sha256');
  const migrations = join(apiDir, 'migrations');
  for (const name of readdirSync(migrations).sort()) {
    if (!name.endsWith('.sql')) continue;
    hash.update(name);
    hash.update(readFileSync(join(migrations, name)));
  }
  hash.update(readFileSync(join(apiDir, 'seed.sql')));
  return hash.digest('hex');
}

/**
 * Whether the template on disk was built from this schema. A missing stamp
 * counts as stale, so a half-built template — interrupted between the
 * migrations and the seed — is rebuilt rather than trusted.
 */
export function templateIsCurrent(stampPath, digest) {
  if (!existsSync(stampPath)) return false;
  return readFileSync(stampPath, 'utf8').trim() === digest;
}

/**
 * Fails if something is already listening, before anything is started. Vite
 * gets this from `--strictPort`; the Worker needs it spelled out, and needs it
 * for a sharper reason than "the port is taken". A leftover Worker from an
 * aborted run answers /health perfectly well — it is a Worker — so the wait
 * below would accept it, and the suite would then run against whatever database
 * that process was started with. Binding is the test rather than connecting,
 * because only a bind distinguishes "free" from "listening but not answering
 * yet".
 */
export function assertPortFree(port, what, advice) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error) =>
      reject(
        error.code === 'EADDRINUSE'
          ? new Error(`port ${port} is already in use, so the ${what} cannot start there. ${advice()}`)
          : error,
      ),
    );
    probe.once('listening', () => probe.close(() => resolve()));
    probe.listen(port, '127.0.0.1');
  });
}



/**
 * Waits until the Worker actually answers, and this is load-bearing rather than
 * tidy. Playwright's `webServer` polls exactly one URL — Vite's — and treats the
 * whole stack as ready the moment that answers. Vite answers in about 1.2
 * seconds; Wrangler needs about 3, because it has workerd, miniflare and D1 to
 * bring up. Measured, that left a 1.75-second window in which the app was served
 * and every `/v1` call it made was refused, and the first thing the first spec
 * does is open "/", whose route resolves workspaces before rendering anything.
 *
 * The status alone is not the answer: /health is 200 whether or not the data is
 * reachable, and reports that in its body (apps/api/src/http/app.ts). Since
 * bringing the data layer up is the slow part this wait exists for, `res.ok` on
 * its own would let the suite start against a Worker whose data is not there.
 *
 * The body's `ok` is what is read, rather than one of the two halves beside it:
 * a spec needs the register *and* an account store, and `ok` is the field that
 * means both. It also stays right when a third thing is added to that answer.
 *
 * The seams exist for the tests: nothing here should need a real Worker, a real
 * clock, or sixty seconds to prove which branch it takes.
 */
export async function waitForApi(child, port, options = {}) {
  const { fetchImpl = fetch, delayMs = 200, timeoutMs = 60_000, now = Date.now } = options;
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`the test API exited before it was ready (${child.exitCode ?? child.signalCode})`);
    }
    try {
      const res = await fetchImpl(`http://127.0.0.1:${port}/health`);
      if (res.ok && (await res.json())?.ok === true) return;
    } catch {
      // Not listening yet, or answering with something that is not JSON.
      // Connection refused is the expected state for most of this loop.
    }
    await delay(delayMs);
  }
  throw new Error(`the test API never answered on :${port}`);
}

/**
 * Waits until the Harness Monitor's Worker answers its page. Its page reads the
 * database, so a 200 means the migrations are in and the Worker is serving,
 * which is all a walk needs; there is no health route to ask instead.
 * The seams are waitForApi's, for the same reason.
 */
export async function waitForHarnessMonitor(child, port, options = {}) {
  const { fetchImpl = fetch, delayMs = 200, timeoutMs = 60_000, now = Date.now } = options;
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`the test Harness Monitor exited before it was ready (${child.exitCode ?? child.signalCode})`);
    }
    try {
      if ((await fetchImpl(`http://127.0.0.1:${port}/`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await delay(delayMs);
  }
  throw new Error(`the test Harness Monitor never answered on :${port}`);
}

/**
 * Wrangler prints this once, on its way out, when the command it was given has
 * failed. It is the only thing in the log that separates the run's last fatal
 * from the ordinary stream errors above it, which carry the same `[ERROR]`
 * marker and are far more numerous — a passing run holds about twenty-five of
 * them ("Close the live-updates stream quietly when a browser walks away",
 * issue 128).
 */
const ENDED_BADLY = 'If you think this is a bug then please create an issue';

/**
 * The one named record that is not a failure, and so is read past like the
 * stream errors above.
 *
 * It used to be the crash itself. The Wrangler patch (pnpm-workspace.yaml) made
 * it non-fatal, which is what stopped the browser suite dying mid-run — and
 * turned it into noise of exactly the shape this function prefers: one record
 * per browser that walks away from the live-updates stream, dozens a run, each
 * of them nearer the end of the log than whatever actually kills Wrangler next.
 * Left in, the next crash would be reported as this one.
 *
 * **Both halves, because the heading alone is every ProxyWorker error.**
 * Wrangler passes `Error inside ProxyWorker` as the reason for anything the
 * proxy could not do and puts what actually went wrong in the cause, so a
 * proxy that is failing for a reason worth knowing wears the same heading as a
 * closed tab. The patch exempts the same pair, and the two must agree: skip on
 * the heading here and the one ProxyWorker error still worth reading would be
 * the only one this function could not name.
 */
const NO_LONGER_A_FAILURE = 'Error inside ProxyWorker';
const WALKED_AWAY = 'Network connection lost.';

/**
 * The newest log Wrangler wrote in `dir` since `since`, or null if it wrote
 * none.
 *
 * Newest rather than named, because the name carries the start time and this
 * suite starts exactly one `wrangler dev`; the template build runs earlier and
 * writes elsewhere.
 *
 * `since` is what stops the previous run's log being read out as this run's
 * reason. Wrangler keeps its old files until it prunes them, so a Worker that
 * died before it could write anything — a failed spawn, which is what an
 * application-control policy blocking `workerd.exe` looks like — would
 * otherwise be explained by whatever went wrong the last time.
 *
 * A file that disappears between the listing and the stat is skipped rather
 * than thrown over: Wrangler prunes its own old files, and this runs from an
 * exit handler where a throw costs more than a missing candidate.
 */
export function newestLog(dir, since = 0) {
  if (!existsSync(dir)) return null;
  let newest = null;
  let newestAt = -Infinity;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.log')) continue;
    const path = join(dir, name);
    let at;
    try {
      at = statSync(path).mtimeMs;
    } catch {
      continue;
    }
    if (at < since || at <= newestAt) continue;
    newest = path;
    newestAt = at;
  }
  return newest;
}

/**
 * Why a `wrangler dev` run ended, read out of its own log — because what it
 * prints to the terminal is often nothing at all.
 *
 * That is not a figure of speech. The crash this exists for prints `✘ [ERROR]`
 * with an empty message, because the ProxyWorker's error crosses a worker
 * boundary as a plain object and Wrangler rebuilds it as a bare `Error`
 * (`castErrorCause`, wrangler 4.128.0); the reason survives only in the log,
 * as a `cause`. Two E2E jobs died that way on 3 September 2026 and the console
 * said nothing either time, so the reason cost an artifact download each.
 *
 * The reason it read out — `Error inside ProxyWorker: Network connection lost.`
 * — is patched out of Wrangler now (pnpm-workspace.yaml), and this stays: it is
 * what named the crash in the first place, and it is how the next one gets
 * named too.
 *
 * Read backwards from `ENDED_BADLY` so the ordinary stream errors above it are
 * never mistaken for the reason: the fatal is the *last* thing that happened,
 * and everything before that marker belongs to the run rather than to its end.
 * A named source is preferred over a printed line for the same reason - it
 * appears when a controller reported a failure, while `[ERROR]` is also what
 * every closed tab produces. `NO_LONGER_A_FAILURE` with `WALKED_AWAY` for its
 * cause is the exception the patch created and the reason that "only" is now an
 * "also": one named record every closed tab does produce, skipped rather than
 * preferred.
 *
 * Pure, and takes the text rather than the path, so the shapes below can be
 * asserted without a Worker to kill.
 */
export function fatalReason(log) {
  const endedBadly = log.lastIndexOf(ENDED_BADLY);
  if (endedBadly === -1) return null;
  const beforeTheEnd = log.slice(0, endedBadly);

  // `Error in <source>: <reason>` followed by the cause it was given, which is
  // where the sentence a human wants ("Network connection lost.") actually is.
  //
  // Only within that record. The one after it is `=> Error contextual data`, a
  // megabyte of bundled configuration and source that has `message:` in it more
  // than once — so an unbounded search would answer a fatal with no cause of
  // its own by quoting a line of somebody else's library.
  const causeIn = (match) =>
    beforeTheEnd
      .slice(match.index)
      .split('\n---\n')[0]
      .match(/message: '([^']*)'/)?.[1] ?? '';

  // The last one that is a failure at all. Both halves are needed to tell that:
  // the heading a browser walking away produces is the heading of every other
  // ProxyWorker error too (`NO_LONGER_A_FAILURE`), so skipping on it alone
  // would leave the one ProxyWorker error worth reading about as the only one
  // with no name.
  const named = [...beforeTheEnd.matchAll(/^Error in [^\n:]+: (.+)$/gm)]
    .filter(
      (match) => !(match[1].startsWith(NO_LONGER_A_FAILURE) && causeIn(match) === WALKED_AWAY),
    )
    .at(-1);
  if (named) {
    const reason = named[1].trim();
    const cause = causeIn(named);
    return cause ? `${reason}: ${cause}` : reason;
  }

  // Otherwise whatever Wrangler managed to print. `[ERROR]` rather than the
  // cross that precedes it: that is `✘` on a terminal that can draw one and a
  // plain `X` on Windows, and both end up in the file.
  //
  // The *last* one, and no skipping past it when it is empty. Skipping was the
  // bug: the fatal this whole function exists for prints an empty `[ERROR]`,
  // so passing over it reached back into the ordinary stream errors above and
  // named a closed tab as the cause of death — the one thing the paragraph
  // above promises not to do. An empty last error means Wrangler recorded no
  // reason, which exitReport says out loud along with where to look.
  const printed = [...beforeTheEnd.matchAll(/\[ERROR\][ \t]*(.*)$/gm)].at(-1);
  return printed?.[1].trim() || null;
}

/**
 * The sentence to print when a half of the stack has exited: what died, with
 * what code, and — where there is a log to read — why.
 *
 * Assembled here rather than at the call site so the "no log" and "a log that
 * explains nothing" cases are decided once and can be asserted. Both are
 * ordinary: Vite writes no log at all, and a Worker that was killed rather than
 * failing leaves one with no fatal in it.
 */
export function exitReport(what, code, logPath, log) {
  const reason = log === null ? null : fatalReason(log);
  if (reason) return `the ${what} exited (${code}): ${reason}\n  Wrangler's log: ${logPath}`;
  if (logPath) return `the ${what} exited (${code}); Wrangler's log records no reason: ${logPath}`;
  return `the ${what} exited (${code}), leaving no log to say why`;
}
