//
// One night of the dependency fixes, in order ("Open one pull request a night
// with every fix that can be applied, and list the rest", issue 2420; "Find the
// package that breaks CI, leave it out and list it", issue 2421): read what is
// needed, work out the set, resolve it, and only then write to GitHub, so a
// night that fails on the way has changed nothing there. Everything that reaches
// outside is a port handed in, which is how the order is asserted by
// `node --test`; scripts/dependency-fixes.mjs supplies the real ones.
//
// The night, in order:
// 1. `main` red: stop, since the job could not tell its own failures from main's.
// 2. Decide the set, leaving out what an earlier night found at fault and is
//    not yet due again (read back from the stuck issue), and resolve it.
// 3. Close last night's pull requests and open the night's.
// 4. Wait for CI. Red: run the failed part once more. Still red: halve the set
//    on one draft pull request that never merges (dependency-search.mjs), then
//    open a clean pull request with what was kept and wait for CI on it. Green:
//    made ready, or left a draft and said in the issue where GitHub will not. Red,
//    or no answer: left a draft and said in the issue.
// 5. Write the issue.
//
// A night uses at most MOST_ROUNDS rounds of CI, every wait counting as one, the
// first pull request's and the clean one's too. Whatever it has not settled is
// listed as such and tried again the next night.
//
// The seam the next piece uses: what is done with a green pull request, the
// ready one, is not here at all ("Merge the green pull request, then switch off
// Dependabot's own"); `outcome.pull` says its number, its commit and whether it is ready.
//

import { decideFixes, appliedMoves, stuckAfter } from './dependency-fixes.mjs';
import { NightError, decideIssue, heldFrom, readMemory, renderPull, renderTrial, runLink } from './dependency-issue.mjs';
import { parseLockfile, patchedPackages } from './dependency-lockfile.mjs';
import { MOST_ROUNDS, searchAtFault, worstTrials } from './dependency-search.mjs';

/**
 * @typedef {object} Ports
 * @property {() => Promise<import('./dependency-alerts.mjs').Alert[]>} readAlerts every open alert on the app's lockfile; throws where any page cannot be read
 * @property {() => Promise<{ lockfile: string, workspace: string }>} readWorkspace
 * @property {(name: string) => Promise<import('./dependency-fixes.mjs').Manifest>} registry throws where the registry does not answer
 * @property {(plan: { forced: object[], edits: object[], exempt: string[] }) => Promise<{ lockfile: string, files: { path: string, text: string }[] }>} resolve always from the original lockfile and settings
 * @property {() => number} now
 * @property {() => Promise<{ red: boolean, runUrl?: string }>} [mainIsRed] a read, so a dry run has it too; a real night has it among the `github` ports
 * @property {() => Promise<{ number: number, state: 'open'|'closed', body: string } | null>} [findIssue] a read, so a dry run has it too
 * @property {{ openPulls: () => Promise<{ number: number, trial?: boolean }[]>, closePull: (number: number, note: string) => Promise<void>, publish: (pull: { kind: 'pull'|'trial'|'clean', date: string, files: { path: string, text: string }[], body: string, draft?: boolean, existing?: number }) => Promise<{ url: string, number?: number, sha?: string }>, markReady?: (number: number) => Promise<void>, findIssue: () => Promise<{ number: number, state: 'open'|'closed', body: string } | null>, writeIssue: (action: object) => Promise<void>, ci?: { wait: (input: { sha: string, after?: number }) => Promise<{ answer: 'green'|'red'|'none', detail: string, runId?: number, attempt?: number }>, rerun: (input: { sha: string }) => Promise<void> } }} [github] (with `mainIsRed` too) left out in a dry run, where nothing is written to GitHub; without `ci` the night does not wait for it
 */

/** Runs one step of the night; a failure leaves it as a `NightError` that says which step, so the public issue can say so in a fixed sentence. */
async function within(step, work) {
  try {
    return await work();
  } catch (error) {
    throw error instanceof NightError ? error : new NightError(step, error?.message ?? String(error), { cause: error });
  }
}

/** The plan to resolve for some of the night's units. */
export function planFor(decided, ids) {
  const chosen = decided.units.filter((unit) => ids.includes(unit.id));
  const forced = chosen.flatMap((unit) => unit.members).sort((a, b) => a.name.localeCompare(b.name) || a.line.localeCompare(b.line));
  const edits = [...new Map(chosen.flatMap((unit) => unit.edits).map((edit) => [`${edit.importer}|${edit.name}|${edit.from}`, edit])).values()];
  return { forced, edits, exempt: forced.filter((entry) => entry.exempt).map((entry) => `${entry.name}@${entry.version}`) };
}

/**
 * @param {{ ports: Ports, date: string, repo?: string, log?: (line: string) => void, quiet?: boolean }} options `quiet` keeps counts of alerts and of what waits out of the log, which on GitHub Actions of a public repository anybody can read
 */
export async function runNight({ ports, date, repo = '', log: write = () => {}, quiet = false }) {
  const log = quiet ? () => {} : write;
  const github = ports.github;
  const findIssue = ports.findIssue ?? github?.findIssue;
  // A real night has its readers among the GitHub ports, a dry run beside them.
  const mainIsRed = ports.mainIsRed ?? github?.mainIsRed;
  const outcome = { alerts: 0, forced: [], moves: [], stuck: [], closed: [], pull: null, issue: { kind: 'none' }, units: 0, rounds: 0, proof: [], notes: [], main: { red: false } };

  outcome.main = mainIsRed ? await within('main', () => mainIsRed()) : { red: false };
  if (outcome.main.red) {
    // From here the night stops: last night's drafts are closed, the issue says why, and nothing is opened.
    if (github) {
      for (const pull of await within('publish', () => github.openPulls())) {
        if (!pull.trial) continue;
        await within('publish', () => github.closePull(pull.number, 'Closed: main is red, so the night did not run.'));
        outcome.closed.push(pull.number);
      }
      outcome.issue = decideIssue(await within('issue', () => github.findIssue()), { failed: { step: 'main', runUrl: outcome.main.runUrl } });
      await within('issue', () => github.writeIssue(outcome.issue));
    } else outcome.issue = { kind: 'none' };
    outcome.stoppedFor = 'main';
    return outcome;
  }

  const existing = findIssue ? await within('issue', () => findIssue()) : null;
  const held = heldFrom(readMemory(existing?.body, { repo, today: date }), { repo, today: date });

  const alerts = await within('alerts', () => ports.readAlerts());
  outcome.alerts = alerts.length;
  log(`${alerts.length} open alerts on the app's lockfile`);

  let lockfile = null;
  let after = null;
  let decided = null;
  let files = [];
  if (alerts.length > 0) {
    const { lockfile: before, workspace } = await ports.readWorkspace();
    lockfile = parseLockfile(before);
    decided = await decideFixes({ alerts, lockfile, registry: (name) => within('registry', () => ports.registry(name)), patched: patchedPackages(workspace), now: ports.now(), held });
    outcome.forced = decided.forced;
    outcome.units = decided.units.length;
    log(`${decided.forced.length} package lines to move in ${decided.units.length} units, ${decided.edits.length} ranges to edit, ${decided.waitingGroups.size} lines waiting for a release to turn 3 days old`);

    after = lockfile;
    if (decided.forced.length > 0) {
      const resolved = await within('resolve', () => ports.resolve(planFor(decided, decided.units.map((unit) => unit.id))));
      after = parseLockfile(resolved.lockfile);
      files = [{ path: 'pnpm-lock.yaml', text: resolved.lockfile }, ...resolved.files];
      outcome.moves = appliedMoves(decided.forced, lockfile, after);
    }
  }
  const stuckNow = () => (decided ? stuckAfter({ alerts, before: lockfile, after, decided }) : []);
  outcome.stuck = stuckNow();

  if (!github) {
    // A dry run: what the issue would say if none existed yet, and what a red night would cost.
    outcome.issue = decideIssue(null, { stuck: outcome.stuck });
    outcome.worstRounds = decided ? 2 + worstTrials(decided.units.length, 1) + 1 : 0;
    return outcome;
  }

  // From here on GitHub is written to: last night's pull requests are closed first, so there is never a second one open.
  let trial = null;
  try {
    for (const pull of await within('publish', () => github.openPulls())) {
      await within('publish', () => github.closePull(pull.number, "Closed by tonight's run, which starts again from today's alerts."));
      outcome.closed.push(pull.number);
    }
    if (outcome.moves.length > 0) outcome.pull = await within('publish', () => github.publish({ kind: 'pull', date, files, body: renderPull(outcome.moves, { date }) }));

    if (outcome.pull && github.ci && decided) {
      const settled = await prove({ github, ports, decided, outcome, date, repo, lockfile, files, log, setTrial: (value) => (trial = value) });
      if (settled) after = settled.after;
      outcome.stuck = stuckNow();
    }
  } finally {
    // The draft never merges and is closed whether the night worked or not; a night that was killed leaves it for the next one.
    if (trial) await github.closePull(trial, 'Closed: the night is over.').catch(() => {});
  }

  outcome.issue = decideIssue(await within('issue', () => github.findIssue()), { stuck: outcome.stuck, notes: outcome.notes });
  if (outcome.issue.kind !== 'none') await within('issue', () => github.writeIssue(outcome.issue));
  return outcome;
}

/**
 * Waits for CI on the night's pull request, and where it stays red twice finds what to leave out.
 * Changes `outcome` (the pull request, its moves, the notes, the rounds) and `decided.blocked`, and
 * answers with the lockfile the night ends on, where that is not the first one.
 */
async function prove({ github, ports, decided, outcome, date, repo, lockfile, files, log, setTrial }) {
  const full = outcome.pull;
  const link = (result) => (result?.runId ? runLink(repo, result.runId) : undefined);
  const ask = async (sha, after, what) => {
    outcome.rounds += 1;
    const result = await within('ci', () => github.ci.wait({ sha, after }));
    outcome.proof.push(`${what}: ${result.answer}${result.answer === 'none' ? ` (${result.detail})` : ''}`);
    log(`round ${outcome.rounds}, ${what}: ${result.answer}`);
    return result;
  };

  const first = await ask(full.sha, 0, "the night's pull request");
  if (first.answer === 'green') return null;
  if (first.answer === 'none') {
    outcome.notes.push({ kind: 'no-answer' });
    return null;
  }
  await within('ci', () => github.ci.rerun({ sha: full.sha }));
  const second = await ask(full.sha, first.attempt ?? 1, 'the failed part once more');
  if (second.answer === 'green') return null;
  if (second.answer === 'none') {
    outcome.notes.push({ kind: 'no-answer' });
    return null;
  }

  // Red twice: halve the set on the draft.
  const ids = decided.units.map((unit) => unit.id);
  let trialNumber = null;
  let lastGreen = null;
  const ci = async (set) => {
    const resolved = await within('resolve', () => ports.resolve(planFor(decided, set)));
    const published = await within('publish', () => github.publish({ kind: 'trial', date, files: [{ path: 'pnpm-lock.yaml', text: resolved.lockfile }, ...resolved.files], body: renderTrial({ date }), draft: true, existing: trialNumber ?? undefined }));
    trialNumber = published.number ?? trialNumber;
    setTrial(trialNumber);
    const result = await ask(published.sha, 0, `a set of ${set.length} of ${ids.length} units`);
    if (result.answer === 'green') lastGreen = { set, resolved };
    return { answer: result.answer, runUrl: link(result) };
  };
  const found = await searchAtFault({ units: ids, ci, budget: MOST_ROUNDS - outcome.rounds - 1, red: { runUrl: link(second) } });

  const byId = new Map(decided.units.map((unit) => [unit.id, unit]));
  for (const { id, runUrl } of found.bad) {
    for (const owner of byId.get(id).owners) decided.blocked.set(`${owner.package}@${owner.line}`, { kind: 'at-fault', version: owner.version, date, url: runUrl ?? link(second) });
  }
  for (const id of found.unsettled) {
    for (const owner of byId.get(id).owners) decided.blocked.set(`${owner.package}@${owner.line}`, { kind: 'unsettled' });
  }
  if (found.stopped === 'rounds') outcome.notes.push({ kind: 'rounds' });
  if (found.stopped === 'no-answer') outcome.notes.push({ kind: 'no-answer' });

  await within('publish', () => github.closePull(full.number, 'Closed: CI failed twice, so the packages at fault were left out and a new pull request opened.'));
  outcome.closed.push(full.number);
  outcome.pull = null;
  outcome.moves = [];
  if (found.keep.length === 0) return { after: lockfile };

  const resolved = found.proven && lastGreen ? lastGreen.resolved : await within('resolve', () => ports.resolve(planFor(decided, found.keep)));
  const cleanFiles = [{ path: 'pnpm-lock.yaml', text: resolved.lockfile }, ...resolved.files];
  const kept = planFor(decided, found.keep).forced;
  const moves = appliedMoves(kept, lockfile, parseLockfile(resolved.lockfile));
  const clean = await within('publish', () => github.publish({ kind: 'clean', date, files: cleanFiles, body: renderPull(moves, { date }), draft: true }));
  outcome.pull = { ...clean, ready: false };
  outcome.moves = moves;
  const result = await ask(clean.sha, 0, 'the pull request without the packages at fault');
  if (result.answer === 'green') {
    // The pull request is green and stays open as a draft: a failure here must not lose what the night found, so it is said in the issue.
    try {
      await github.markReady(clean.number);
      outcome.pull.ready = true;
    } catch (error) {
      // A token that cannot be made is a setup problem and fails the night; anything else GitHub refuses is said in the issue.
      if (error instanceof NightError && error.step === 'token') throw error;
      log(`the pull request could not be made ready: ${error?.message ?? error}`);
      outcome.notes.push({ kind: 'not-ready', url: clean.url });
    }
  } else outcome.notes.push(result.answer === 'red' ? { kind: 'clean-red', url: link(result) } : { kind: 'no-answer' });
  return { after: parseLockfile(resolved.lockfile) };
}

/** The issue after a night that failed: says which step, changes no pull request, and never closes the issue. */
export async function reportFailure({ github, failed }) {
  const action = decideIssue(await github.findIssue(), { failed });
  await github.writeIssue(action);
  return action;
}
