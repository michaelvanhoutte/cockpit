//
// What the nightly dependency fixes print and hand to git ("Open one pull
// request a night with every fix that can be applied, and list the rest", issue
// 2420). The Actions log of a public repository is public, so on Actions it
// says nothing of how many alerts are open, which fix is critical or what waits
// for a release to turn 3 days old; and no line of it holds a token or a
// response body. Pure: data in, text or an environment out.
//

import { reasonText } from './dependency-issue.mjs';
import { MOST_ROUNDS } from './dependency-search.mjs';

/** Whether the job runs on GitHub Actions, where its log is public. */
export const onActions = (env = process.env) => env.GITHUB_ACTIONS === 'true';

/** The text a run prints. `quiet` leaves out the alert count and which fixes are critical. */
export function renderOutcome(outcome, { dryRun, quiet }) {
  const out = [];
  if (outcome.stoppedFor === 'main') {
    out.push('main is red, so no pull request was opened.', `Closed draft pull requests: ${outcome.closed.join(', ') || 'none'}`, `Issue: ${outcome.issue.kind}`);
    return `${out.join('\n')}\n`;
  }
  if (!quiet) out.push(`${dryRun ? 'DRY RUN, nothing was written to GitHub. ' : ''}${outcome.alerts} open alerts on the app's lockfile.`, '');
  else if (dryRun) out.push('DRY RUN, nothing was written to GitHub.', '');
  out.push(`Forced into the lockfile (${outcome.forced.length}):`);
  for (const entry of outcome.forced) out.push(`  ${entry.name}@${entry.line} -> ${entry.version}${entry.exempt && !quiet ? '  (critical, no wait)' : ''}`);
  out.push('', `What moved after resolving (${outcome.moves.length}):`);
  for (const move of outcome.moves) out.push(`  ${move.name} ${move.line}: ${move.from.join(', ') || '-'} -> ${move.to.join(', ') || '-'}`);
  out.push('', `Left out, as the issue would list it (${outcome.stuck.length}):`);
  for (const line of outcome.stuck) out.push(`  ${line.package} ${line.line}${line.partly ? ' (partly stuck)' : ''}: ${reasonText(line.reason)}`);
  if (!dryRun) {
    if (outcome.rounds > 0) out.push('', `Rounds of CI used: ${outcome.rounds}`, ...outcome.proof.map((line) => `  ${line}`));
    out.push('', `Closed pull requests: ${outcome.closed.join(', ') || 'none'}`, `Pull request: ${outcome.pull?.url ?? 'none'}${outcome.pull?.ready === false ? ' (draft: not made ready)' : ''}`, `Merge: ${outcome.merge ? (outcome.merge.merged ? 'merged' : `not merged (${outcome.merge.why})`) : 'none'}`, `Issue: ${outcome.issue.kind}`);
  } else {
    out.push('', `main: ${outcome.main?.red ? 'red, a real night would stop here' : 'not red'}. ${outcome.units ?? 0} units that move together; if CI were red twice and one package were at fault, finding it and checking the rest would take ${outcome.worstRounds ?? 0} rounds with no limit; a night stops at ${MOST_ROUNDS}, and the last round checks the rest on the clean pull request. A green pull request is then merged, after one more round if main moved meanwhile, which counts towards the same ${MOST_ROUNDS}.`);
  }
  if (dryRun) out.push('', outcome.issue.kind === 'none' ? 'No issue would be opened.' : `The issue, if none existed, would read:\n${outcome.issue.body}`);
  return `${out.join('\n')}\n`;
}

/** An error's text with every secret taken out, for the run log: GitHub masks the App's token there only as long as it is written as it was given. */
export function redact(text, secrets) {
  let result = String(text ?? '');
  for (const secret of secrets) if (secret && String(secret).length >= 4) result = result.split(String(secret)).join('***');
  return result;
}

/** The forms a token can take in output: as given, and as the header git is handed it. */
export const secretsOf = (token) => (token ? [token, Buffer.from(`x-access-token:${token}`).toString('base64')] : []);

/**
 * What a failed night writes to the run log. On Actions the log is public and pnpm's own message
 * can name a package and a version that waits for its age, so a failed resolve is said by its step only.
 */
export function logText(error, { quiet, secrets = [] }) {
  if (quiet && error?.step === 'resolve') return 'pnpm could not resolve the set. Its output is kept out of this public log: run `node scripts/dependency-fixes.mjs --dry-run` to read it.';
  return redact(error?.message, secrets);
}

/**
 * The environment `git push` gets to act as the App: the token goes in a header, as `actions/checkout` does,
 * and never into the remote's address, which git prints when a push fails. Any config already given by
 * the environment stays, and this entry goes after it.
 */
export function pushEnvironment(base, token) {
  const count = Number.parseInt(base.GIT_CONFIG_COUNT ?? '0', 10) || 0;
  return {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: 'http.https://github.com/.extraheader',
    [`GIT_CONFIG_VALUE_${count}`]: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  };
}

/**
 * The environment a child process (pnpm, git) gets: everything the job has except what can act as it. A removal
 * list, not an allow list, so PATH, HOME and pnpm's own settings keep working on any system; names match in any
 * letter case, since Windows has no case. Only the push is given a header, by pushEnvironment.
 */
export function withoutSecrets(env) {
  const secret = (name) => /^(APP_TOKEN|APP_KEY|GITHUB_TOKEN|GH_TOKEN)$/.test(name) || /^ACTIONS_.*TOKEN/.test(name);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !secret(name.toUpperCase())));
}