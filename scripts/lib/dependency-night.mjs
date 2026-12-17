//
// One night of the dependency fixes, in order ("Open one pull request a night
// with every fix that can be applied, and list the rest", issue 2420): read what
// is needed, work out the set, resolve it, and only then write to GitHub, so a
// night that fails on the way has changed nothing there. Everything that reaches
// outside is a port handed in, which is how the order is asserted by
// `node --test`; scripts/dependency-fixes.mjs supplies the real ones.
//
// The seams the next pieces use: `decide` and `resolve` are separate steps
// ("Find the package that breaks CI, leave it out and list it" tries smaller
// sets between them), and what is done with a green pull request is not here at
// all ("Merge the green pull request, then switch off Dependabot's own").
//

import { decideFixes, appliedMoves, stuckAfter } from './dependency-fixes.mjs';
import { NightError, decideIssue, renderPull } from './dependency-issue.mjs';
import { parseLockfile, patchedPackages } from './dependency-lockfile.mjs';

/**
 * @typedef {object} Ports
 * @property {() => Promise<import('./dependency-alerts.mjs').Alert[]>} readAlerts every open alert on the app's lockfile; throws where any page cannot be read
 * @property {() => Promise<{ lockfile: string, workspace: string }>} readWorkspace
 * @property {(name: string) => Promise<import('./dependency-fixes.mjs').Manifest>} registry throws where the registry does not answer
 * @property {(plan: { forced: object[], edits: object[], exempt: string[] }) => Promise<{ lockfile: string, files: { path: string, text: string }[] }>} resolve
 * @property {() => number} now
 * @property {{ openPulls: () => Promise<{ number: number }[]>, closePull: (number: number, note: string) => Promise<void>, publish: (pull: { date: string, files: { path: string, text: string }[], body: string }) => Promise<{ url: string }>, findIssue: () => Promise<{ number: number, state: 'open'|'closed', body: string } | null>, writeIssue: (action: object) => Promise<void> }} [github] left out in a dry run, where nothing is written to GitHub
 */

/** Runs one step of the night; a failure leaves it as a `NightError` that says which step, so the public issue can say so in a fixed sentence. */
async function within(step, work) {
  try {
    return await work();
  } catch (error) {
    throw error instanceof NightError ? error : new NightError(step, error?.message ?? String(error), { cause: error });
  }
}

/**
 * @param {{ ports: Ports, date: string, log?: (line: string) => void, quiet?: boolean }} options `quiet` keeps counts of alerts and of what waits out of the log, which on GitHub Actions of a public repository anybody can read
 */
export async function runNight({ ports, date, log: write = () => {}, quiet = false }) {
  const log = quiet ? () => {} : write;
  const alerts = await within('alerts', () => ports.readAlerts());
  log(`${alerts.length} open alerts on the app's lockfile`);

  let moves = [];
  let stuck = [];
  let forced = [];
  let files = [];
  if (alerts.length > 0) {
    const { lockfile: before, workspace } = await ports.readWorkspace();
    const lockfile = parseLockfile(before);
    const decided = await decideFixes({ alerts, lockfile, registry: (name) => within('registry', () => ports.registry(name)), patched: patchedPackages(workspace), now: ports.now() });
    forced = decided.forced;
    log(`${forced.length} package lines to move, ${decided.edits.length} ranges to edit, ${decided.waitingGroups.size} lines waiting for a release to turn 3 days old`);

    let after = lockfile;
    if (forced.length > 0) {
      const resolved = await within('resolve', () => ports.resolve({ forced, edits: decided.edits, exempt: forced.filter((entry) => entry.exempt).map((entry) => `${entry.name}@${entry.version}`) }));
      after = parseLockfile(resolved.lockfile);
      files = [{ path: 'pnpm-lock.yaml', text: resolved.lockfile }, ...resolved.files];
      moves = appliedMoves(forced, lockfile, after);
    }
    stuck = stuckAfter({ alerts, before: lockfile, after, decided });
  }

  const github = ports.github;
  const outcome = { alerts: alerts.length, forced, moves, stuck, closed: [], pull: null, issue: { kind: 'none' } };
  if (!github) {
    // A dry run: what the issue would say if none existed yet.
    outcome.issue = decideIssue(null, { stuck });
    return outcome;
  }

  // From here on GitHub is written to: last night's pull request is closed first, so there is never a second one open.
  for (const pull of await within('publish', () => github.openPulls())) {
    await within('publish', () => github.closePull(pull.number, "Closed by tonight's run, which starts again from today's alerts."));
    outcome.closed.push(pull.number);
  }
  if (moves.length > 0) outcome.pull = await within('publish', () => github.publish({ date, files, body: renderPull(moves, { date }) }));

  outcome.issue = decideIssue(await within('issue', () => github.findIssue()), { stuck });
  if (outcome.issue.kind !== 'none') await within('issue', () => github.writeIssue(outcome.issue));
  return outcome;
}

/** The issue after a night that failed: says which step, changes no pull request, and never closes the issue. */
export async function reportFailure({ github, failed }) {
  const action = decideIssue(await github.findIssue(), { failed });
  await github.writeIssue(action);
  return action;
}
