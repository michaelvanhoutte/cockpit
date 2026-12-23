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
// 5. Merge the pull request that is green ("Merge the green pull request, then
//    switch off Dependabot's own", issue 2422): only the one this night opened, at the
//    commit it made, once the required checks beside CI passed there too. If `main`
//    moved since the base the set was built on, bring it in once and run CI once more, a round of the same 8;
//    if it moved again, or the merge conflicts, leave it for tomorrow.
// 6. Write the issue, last, so it is true of what was merged.
//
// A night uses at most MOST_ROUNDS rounds of CI, every wait counting as one, the
// first pull request's and the clean one's too. Whatever it has not settled is
// listed as such and tried again the next night.
//
// `outcome.merge` says what became of the green pull request.
//

import { decideFixes, appliedMoves, stuckAfter } from './dependency-fixes.mjs';
import { BRANCH_PREFIX, TRIAL_BRANCH, NightError, decideIssue, heldFrom, readMemory, renderPull, renderTrial, runLink } from './dependency-issue.mjs';
import { MERGE_METHOD, isOurMerge, judge } from './dependency-merge.mjs';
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
 * @property {{ openPulls: () => Promise<{ number: number, trial?: boolean }[]>, closePull: (number: number, note: string) => Promise<void>, publish: (pull: { kind: 'pull'|'trial'|'clean', date: string, files: { path: string, text: string }[], body: string, draft?: boolean, existing?: number }) => Promise<{ url: string, number?: number, sha?: string }>, markReady?: (number: number) => Promise<void>, findIssue: () => Promise<{ number: number, state: 'open'|'closed', body: string } | null>, writeIssue: (action: object) => Promise<void>, ci?: { wait: (input: { sha: string, branch: string, after?: number }) => Promise<{ answer: 'green'|'red'|'none', detail: string, solid?: boolean, runId?: number, attempt?: number }>, checks: (input: { sha: string, branch: string }) => Promise<{ passed: boolean, name?: string, detail?: string }>, rerun: (input: { sha: string, branch: string }) => Promise<void> }, viewPull?: (number: number) => Promise<import('./dependency-merge.mjs').View>, updateBranch?: (input: { number: number, expected: string, main: string }) => Promise<{ sha?: string }>, merge?: (input: { number: number, sha: string, method: string }) => Promise<{ merged: boolean, status?: number }> }} [github] (with `mainIsRed` too) left out in a dry run, where nothing is written to GitHub; without `ci` the night does not wait for it, and with it the night needs `viewPull`, `updateBranch` and `merge` too (`missingPorts`), so a night cannot quietly never merge
 */

/** Every port a night that waits for CI calls on GitHub, which is the whole of a real night. */
export const CI_PORTS = ['wait', 'checks', 'rerun'];
export const GITHUB_PORTS = ['openPulls', 'closePull', 'publish', 'markReady', 'findIssue', 'writeIssue', 'mainIsRed', 'viewPull', 'updateBranch', 'merge'];

/** The names a night with these GitHub ports would call and does not find: empty for a real night. */
export function missingPorts(github) {
  return [...GITHUB_PORTS.filter((name) => typeof github?.[name] !== 'function'), ...CI_PORTS.filter((name) => typeof github?.ci?.[name] !== 'function').map((name) => `ci.${name}`)];
}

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
  // A night that waits for CI also merges: with a port missing it would go on never merging, and look as if nothing was green.
  if (github?.ci) {
    const missing = missingPorts({ ...github, mainIsRed: github.mainIsRed ?? ports.mainIsRed });
    if (missing.length > 0) throw new NightError('other', `the night is missing ports: ${missing.join(', ')}`);
  }
  const outcome = { merge: null, alerts: 0, forced: [], moves: [], stuck: [], closed: [], pull: null, issue: { kind: 'none' }, units: 0, rounds: 0, proof: [], notes: [], main: { red: false } };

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
      if (settled.after) after = settled.after;
      outcome.stuck = stuckNow();
      if (settled.solid && outcome.pull.ready !== false) await mergeWhenGreen({ github, outcome, date, repo, log });
    }
  } finally {
    // The draft never merges and is closed whether the night worked or not; a night that was killed leaves it for the next one.
    if (trial) await github.closePull(trial, 'Closed: the night is over.').catch(() => {});
  }

  if (outcome.merge?.check) outcome.notes.push({ kind: 'check-not-passed', url: outcome.merge.url, name: outcome.merge.check });
  if (outcome.merge?.refused) outcome.notes.push({ kind: 'merge-refused', url: outcome.merge.url });
  outcome.issue = decideIssue(await within('issue', () => github.findIssue()), { stuck: outcome.stuck, notes: outcome.notes });
  if (outcome.issue.kind !== 'none') await within('issue', () => github.writeIssue(outcome.issue));
  return outcome;
}

/**
 * Waits for CI on the night's pull request, and where it stays red twice finds what to leave out.
 * Changes `outcome` (the pull request, its moves, the notes, the rounds) and `decided.blocked`, and
 * answers with the lockfile the night ends on, where that is not the first one (`after`), and whether
 * the pull request left is green in every required check (`solid`), which is what a merge needs.
 */
async function prove({ github, ports, decided, outcome, date, repo, lockfile, files, log, setTrial }) {
  const full = outcome.pull;
  const link = (result) => (result?.runId ? runLink(repo, result.runId) : undefined);
  const ask = asker({ github, outcome, log });
  const branch = `${BRANCH_PREFIX}${date}`;

  const first = await ask(full.sha, 0, "the night's pull request", branch);
  if (first.answer === 'green') return { after: null, solid: Boolean(first.solid) };
  if (first.answer === 'none') {
    outcome.notes.push({ kind: 'no-answer' });
    return { after: null, solid: false };
  }
  await within('ci', () => github.ci.rerun({ sha: full.sha, branch }));
  const second = await ask(full.sha, first.attempt ?? 1, 'the failed part once more', branch);
  if (second.answer === 'green') return { after: null, solid: Boolean(second.solid) };
  if (second.answer === 'none') {
    outcome.notes.push({ kind: 'no-answer' });
    return { after: null, solid: false };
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
    const result = await ask(published.sha, 0, `a set of ${set.length} of ${ids.length} units`, TRIAL_BRANCH);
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
  if (found.keep.length === 0) return { after: lockfile, solid: false };

  const resolved = found.proven && lastGreen ? lastGreen.resolved : await within('resolve', () => ports.resolve(planFor(decided, found.keep)));
  const cleanFiles = [{ path: 'pnpm-lock.yaml', text: resolved.lockfile }, ...resolved.files];
  const kept = planFor(decided, found.keep).forced;
  const moves = appliedMoves(kept, lockfile, parseLockfile(resolved.lockfile));
  const clean = await within('publish', () => github.publish({ kind: 'clean', date, files: cleanFiles, body: renderPull(moves, { date }), draft: true }));
  outcome.pull = { ...clean, ready: false };
  outcome.moves = moves;
  const result = await ask(clean.sha, 0, 'the pull request without the packages at fault', branch);
  let solid = false;
  if (result.answer === 'green') {
    solid = Boolean(result.solid);
    // The pull request is green and stays open as a draft: a failure here must not lose what the night found, so it is said in the issue.
    try {
      await github.markReady(clean.number);
      outcome.pull.ready = true;
    } catch (error) {
      solid = false;
      // A token that cannot be made is a setup problem and fails the night; anything else GitHub refuses is said in the issue.
      if (error instanceof NightError && error.step === 'token') throw error;
      log(`the pull request could not be made ready: ${error?.message ?? error}`);
      outcome.notes.push({ kind: 'not-ready', url: clean.url });
    }
  } else outcome.notes.push(result.answer === 'red' ? { kind: 'clean-red', url: link(result) } : { kind: 'no-answer' });
  return { after: parseLockfile(resolved.lockfile), solid };
}

/** One round of CI: waits for the answer on a commit pushed to its branch, and counts it towards the night's ${MOST_ROUNDS}. */
function asker({ github, outcome, log }) {
  return async (sha, after, what, branch) => {
    outcome.rounds += 1;
    const result = await within('ci', () => github.ci.wait({ sha, after, branch }));
    outcome.proof.push(`${what}: ${result.answer}${result.answer === 'none' ? ` (${result.detail})` : ''}`);
    log(`round ${outcome.rounds}, ${what}: ${result.answer}`);
    return result;
  };
}

/**
 * Merges the night's pull request, which CI has shown green at `outcome.pull.sha`, and only that one.
 *
 * Checked first, from GitHub's own answer: the pull request is open, is the night's own (its branch, its
 * marker, the account that opened it), is not a draft, has no unresolved conversation, and is still at the
 * commit the night made. Any other answer is "not merged" and writes nothing.
 *
 * The required checks beside CI (`Reviews`, `Engineer approval`) are waited for on every commit it would
 * merge, since GitHub refuses the merge while one is still running. One that does not pass leaves the pull
 * request open and is said in the issue.
 *
 * If `main` is no longer where the set was built, it is brought in once and CI runs once more, if a round is left
 * of the 8. If `main` moves again meanwhile, or bringing it in conflicts, the pull request stays and tomorrow
 * starts over. The merge call carries the commit CI passed, so a push in the last moment is refused by GitHub.
 *
 * Two calls cannot be made one: somebody can merge between the last look at `main` and the merge. The merge
 * still lands, on a `main` newer than the one CI saw; CI on `main` then runs on the result, as after any
 * merge, and the next night does not start while it is red.
 */
async function mergeWhenGreen({ github, outcome, date, repo, log }) {
  const { number } = outcome.pull;
  const ask = asker({ github, outcome, log });
  const expected = { sha: outcome.pull.sha, branch: `${BRANCH_PREFIX}${date}`, author: outcome.pull.author };
  let built = outcome.pull.base;
  const stay = (why) => {
    outcome.merge = { merged: false, why };
    log(`not merged: ${why}`);
  };

  /** Whether the checks beside CI passed on the commit; where not, says so, unless the pull request is no longer the night's to merge. */
  const checked = async () => {
    const result = await within('merge', () => github.ci.checks({ sha: expected.sha, branch: expected.branch }));
    if (result.passed) return true;
    const now = judge(await within('merge', () => github.viewPull(number)), expected);
    stay(now.ok ? `${result.name} ${result.detail}` : now.why);
    if (now.ok) Object.assign(outcome.merge, { check: result.name, url: `https://github.com/${repo}/pull/${number}` });
    return false;
  };

  if (!(await checked())) return undefined;
  let view = await within('merge', () => github.viewPull(number));
  let verdict = judge(view, expected);
  if (!verdict.ok) return stay(verdict.why);

  if (view.main !== built) {
    if (outcome.rounds >= MOST_ROUNDS) return stay('no-round');
    const brought = await within('merge', () => github.updateBranch({ number, expected: expected.sha, main: view.main }));
    if (!brought.sha) return stay('not-updated');
    expected.sha = brought.sha;
    built = view.main;
    const result = await ask(expected.sha, 0, 'after bringing main in', expected.branch);
    if (result.answer !== 'green' || !result.solid) return stay('not-green');
    if (!(await checked())) return undefined;
    view = await within('merge', () => github.viewPull(number));
    verdict = judge(view, expected);
    if (!verdict.ok) return stay(verdict.why);
    if (view.main !== built) return stay('main-moved');
  }

  let answer;
  try {
    answer = await github.merge({ number, sha: expected.sha, method: MERGE_METHOD });
  } catch (error) {
    answer = { merged: false, status: error?.status };
  }
  if (answer.merged) {
    outcome.merge = { merged: true };
    return log('merged');
  }
  // Whatever the call said, what happened is on GitHub: a pull request merged by somebody a moment ago, or by this call that then lost its answer, is merged.
  const after = await within('merge', () => github.viewPull(number));
  if (after.merged) return stay('merged');
  // A later push (409) or `main` moving in the last moment (405, "base branch was modified") is not a refusal of the pull request itself.
  if (answer.status === 409 || after.sha !== expected.sha) return stay('head-moved');
  if (after.main !== built) return stay('main-moved');
  // Only a 4xx is GitHub saying no. A 5xx, or no answer at all, says nothing about the pull request: it stays, and the next night tries again.
  if (!(answer.status >= 400 && answer.status < 500)) {
    log(`the merge got no answer from GitHub (${answer.status ?? 'none'})`);
    return stay('no-answer');
  }
  outcome.merge = { merged: false, why: 'refused', refused: true, url: `https://github.com/${repo}/pull/${number}` };
  log(`GitHub refused the merge (${answer.status ?? 'no answer'})`);
}

/** The issue after a night that failed: says which step, changes no pull request, and never closes the issue. */
export async function reportFailure({ github, failed }) {
  const action = decideIssue(await github.findIssue(), { failed });
  await github.writeIssue(action);
  return action;
}
