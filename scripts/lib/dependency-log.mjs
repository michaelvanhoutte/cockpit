//
// What the nightly dependency fixes print and hand to git ("Open one pull
// request a night with every fix that can be applied, and list the rest", issue
// 2420). The Actions log of a public repository is public, so on Actions it
// says nothing of how many alerts are open, which fix is critical or what waits
// for a release to turn 3 days old; and no line of it holds a token or a
// response body. Pure: data in, text or an environment out.
//

import { reasonText } from './dependency-issue.mjs';

/** Whether the job runs on GitHub Actions, where its log is public. */
export const onActions = (env = process.env) => env.GITHUB_ACTIONS === 'true';

/** The text a run prints. `quiet` leaves out the alert count and which fixes are critical. */
export function renderOutcome(outcome, { dryRun, quiet }) {
  const out = [];
  if (!quiet) out.push(`${dryRun ? 'DRY RUN, nothing was written to GitHub. ' : ''}${outcome.alerts} open alerts on the app's lockfile.`, '');
  else if (dryRun) out.push('DRY RUN, nothing was written to GitHub.', '');
  out.push(`Forced into the lockfile (${outcome.forced.length}):`);
  for (const entry of outcome.forced) out.push(`  ${entry.name}@${entry.line} -> ${entry.version}${entry.exempt && !quiet ? '  (critical, no wait)' : ''}`);
  out.push('', `What moved after resolving (${outcome.moves.length}):`);
  for (const move of outcome.moves) out.push(`  ${move.name} ${move.line}: ${move.from.join(', ') || '-'} -> ${move.to.join(', ') || '-'}`);
  out.push('', `Left out, as the issue would list it (${outcome.stuck.length}):`);
  for (const line of outcome.stuck) out.push(`  ${line.package} ${line.line}${line.partly ? ' (partly stuck)' : ''}: ${reasonText(line.reason)}`);
  if (!dryRun) out.push('', `Closed pull requests: ${outcome.closed.join(', ') || 'none'}`, `Pull request: ${outcome.pull?.url ?? 'none'}`, `Issue: ${outcome.issue.kind}`);
  else out.push('', outcome.issue.kind === 'none' ? 'No issue would be opened.' : `The issue, if none existed, would read:\n${outcome.issue.body}`);
  return `${out.join('\n')}\n`;
}

/** An error's text with every secret taken out, for the run log: GitHub masks the App's token there only as long as it is written as it was given. */
export function redact(text, secrets) {
  let result = String(text ?? '');
  for (const secret of secrets) if (secret && String(secret).length >= 4) result = result.split(String(secret)).join('***');
  return result;
}

/**
 * The environment `git push` gets to act as the App: the token goes in a header, as `actions/checkout` does,
 * and never into the remote's address, which git prints when a push fails.
 */
export function pushEnvironment(base, token) {
  return {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  };
}
