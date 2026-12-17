//
// One night of the dependency fixes, in order ("Open one pull request a night
// with every fix that can be applied, and list the rest", issue 2420): read what
// is needed, work out the set, resolve it, and only then write to GitHub, so a
// night that fails on the way has changed nothing there. Everything that reaches
// outside is a port handed in, which is how the order is asserted by
// `node --test`; scripts/dependency-fixes.mjs supplies the real ones.
//
// The seams the next pieces use: `decide` and `resolve` are separate steps
// (issue 2421 tries smaller sets between them), and what is done with a green
// pull request is not here at all (issue 2422).
//

import { decideFixes, appliedMoves, stuckAfter } from './dependency-fixes.mjs';
import { decideIssue, renderPull } from './dependency-issue.mjs';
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

/**
 * @param {{ ports: Ports, date: string, log?: (line: string) => void }} options
 */
export async function runNight({ ports, date, log = () => {} }) {
  const alerts = await ports.readAlerts();
  log(`${alerts.length} open alerts on the app's lockfile`);

  let moves = [];
  let stuck = [];
  let forced = [];
  let files = [];
  if (alerts.length > 0) {
    const { lockfile: before, workspace } = await ports.readWorkspace();
    const lockfile = parseLockfile(before);
    const decided = await decideFixes({ alerts, lockfile, registry: ports.registry, patched: patchedPackages(workspace), now: ports.now() });
    forced = decided.forced;
    log(`${forced.length} package lines to move, ${decided.edits.length} ranges to edit, ${decided.waitingGroups.size} lines waiting for a release to turn 3 days old`);

    let after = lockfile;
    if (forced.length > 0) {
      const resolved = await ports.resolve({ forced, edits: decided.edits, exempt: forced.filter((entry) => entry.exempt).map((entry) => `${entry.name}@${entry.version}`) });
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
  for (const pull of await github.openPulls()) {
    await github.closePull(pull.number, "Closed by tonight's run, which starts again from today's alerts.");
    outcome.closed.push(pull.number);
  }
  if (moves.length > 0) outcome.pull = await github.publish({ date, files, body: renderPull(moves, { date }) });

  outcome.issue = decideIssue(await github.findIssue(), { stuck });
  if (outcome.issue.kind !== 'none') await github.writeIssue(outcome.issue);
  return outcome;
}

/** The issue after a night that failed: says so, changes no pull request, and never closes the issue. */
export async function reportFailure({ github, failed }) {
  const action = decideIssue(await github.findIssue(), { failed });
  await github.writeIssue(action);
  return action;
}
