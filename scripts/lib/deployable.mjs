//
// Which commit a deploy may put on staging or production ("Tests: staging and
// production deploys spend over 20 minutes repeating tests that already ran:
// deploy only what passed, without running them again", issue 2356). A deploy
// runs no test itself, so this is the only thing between a commit that failed
// and an environment.
//
// - **Both** take only a commit of `main` whose own full run of CI passed. A
//   run replaced while it waited ends `cancelled`: that commit is not
//   deployable, and the newer one that covered it is.
// - **Staging** never goes back: a commit older than the last one a deploy
//   started on is refused. *Started*, not *finished*, because a deploy that
//   failed its health check may be live, and its migrations are applied.
// - **Production** takes only a commit that staging ran, its health check
//   answering; with none named, the one staging runs now. An older commit than
//   production's own is allowed, being how a promotion is rolled back.
//
// What an environment ran is read from GitHub's deployments, which
// scripts/deployment-record.mjs writes with the commit that was deployed.
//
// Everything that reads GitHub or git is an argument, so each rule is asserted
// by `node --test`. **A read that throws refuses the deploy**, saying what
// could not be read: nothing here falls back to deploying.
//

import { shortSha } from './red-main.mjs';

const CI_WORKFLOW = '.github/workflows/ci.yml';

/** Why `run` does not show that `sha` passed `main`'s full run, or `null` where it does. A re-run keeps its run, so a run's answer is its latest attempt's. */
export function whyNotPassed(run, sha) {
  const its = run && run.path === CI_WORKFLOW && run.event === 'push' && run.head_branch === 'main' && run.head_sha === sha;
  if (!its) return 'CI has no full run on main for it';
  if (run.status !== 'completed') return "main's full run for it has not finished";
  if (run.conclusion === 'success') return null;
  if (run.conclusion === 'cancelled') return "main's full run for it was cancelled; where a newer merge replaced it, that commit's run covers it";
  return `main's full run for it did not pass (${run.conclusion})`;
}

/** The commit of the newest of `runs` that passed, or `null`. Newest by run number, which a re-run keeps and which follows `main`'s order. */
export function newestPassed(runs) {
  const passed = runs.filter((run) => whyNotPassed(run, run.head_sha) === null);
  return passed.sort((a, b) => b.run_number - a.run_number)[0]?.head_sha ?? null;
}

/** Whether a deployment's health check answered: GitHub keeps the `success` in its history when a later deployment makes it inactive. */
const finished = (deployment) => deployment.states.includes('success');

/** What an environment runs, in words, from its last deployment. */
export function describeRunning(last) {
  if (!last) return 'no deploy of it is recorded';
  if (finished(last)) return `it runs ${shortSha(last.sha)}`;
  const ended = last.states.some((state) => state === 'failure' || state === 'error');
  return `its last deploy, of ${shortSha(last.sha)}, ${ended ? 'failed' : 'has not finished'}, so what it runs is not certain`;
}

/**
 * Whether `environment` may be deployed, and the commit.
 *
 * @param {{ environment: 'staging'|'production', wanted?: string }} ask `wanted` is a commit SHA, abbreviated or full; blank is the default of the environment
 * @param {{
 *   commit: (given: string) => string|null,
 *   onMain: (sha: string) => boolean,
 *   ciRun: (sha: string) => object|null,
 *   recentRuns: () => object[],
 *   lastDeployment: (environment: string) => { sha: string, states: string[] }|null,
 *   deploymentsOf: (environment: string, sha: string) => { sha: string, states: string[] }[],
 *   isOlder: (sha: string, than: string) => boolean,
 * }} io
 * @returns {{ deploy: boolean, sha: string|null, reason: string, unread: boolean }} `unread` when the refusal is a failed read rather than a rule
 */
export function decideDeploy({ environment, wanted = '' }, io) {
  let sha = null;
  const refuse = (reason) => ({ deploy: false, sha, reason, unread: false });
  let reading = '';
  const read = (what, ask) => {
    reading = what;
    return ask();
  };

  try {
    const given = wanted.trim();
    if (given !== '') {
      sha = /^[0-9a-f]{4,40}$/i.test(given) ? read('the commit', () => io.commit(given)) : null;
      if (sha === null) return refuse(`"${given}" is not a commit of this repository. Give a commit SHA from main, abbreviated or full, or leave it blank.`);
    } else if (environment === 'production') {
      const last = read("staging's last deploy", () => io.lastDeployment('staging'));
      if (!last || !finished(last)) return refuse(`No commit was named, and what staging runs now cannot be taken: ${describeRunning(last)}. Name a commit, or try again once staging's deploy has finished.`);
      sha = last.sha;
    } else {
      sha = newestPassed(read("main's recent runs", () => io.recentRuns()));
      if (sha === null) return refuse("No commit was named, and no recent one passed main's full run.");
    }

    const name = shortSha(sha);
    if (!read("main's history", () => io.onMain(sha))) return refuse(`${name} is not on main.`);

    const failed = whyNotPassed(read("main's full run for the commit", () => io.ciRun(sha)), sha);
    if (failed !== null) return refuse(`${name} may not be deployed: ${failed}.`);

    if (environment === 'production') {
      const ran = read('where the commit ran', () => io.deploymentsOf('staging', sha)).some((each) => each.sha === sha && finished(each));
      if (!ran) return refuse(`${name} may not be deployed: it never ran on staging.`);
      return { deploy: true, sha, reason: `${name} passed main's full run and ran on staging.`, unread: false };
    }

    const last = read("staging's last deploy", () => io.lastDeployment(environment));
    if (last && read("main's history", () => io.isOlder(sha, last.sha))) {
      return refuse(`${name} may not be deployed: a newer commit, ${shortSha(last.sha)}, already was.`);
    }
    return { deploy: true, sha, reason: `${name} passed main's full run.`, unread: false };
  } catch (error) {
    const why = String(error?.message ?? error).split('\n')[0];
    return { deploy: false, sha, reason: `Nothing was deployed, because ${reading} could not be read: ${why}`, unread: true };
  }
}
