//
// What the nightly dependency fixes decide before they merge their own pull
// request ("Merge the green pull request, then switch off Dependabot's own",
// issue 2422). Pure: a pull request as GitHub shows it, and what the night
// itself made, go in; whether it may be merged comes out. The calls are
// scripts/dependency-fixes.mjs's and the order is scripts/lib/dependency-night.mjs.
//
// The job merges only a pull request it opened itself tonight, at the commit it
// made itself tonight. Everything else is "not merged" and says nothing:
// somebody's later push, a lookalike, a pull request closed or merged by hand,
// a draft, an unresolved conversation. The trial draft never merges.
//

import { TRIAL_BRANCH, isOwnPull } from './dependency-issue.mjs';

/** The merge method: this repository always squashes. */
export const MERGE_METHOD = 'squash';

/** The branch the night's pull request targets and merges into. */
const MAIN = 'main';

/**
 * A pull request, flattened to what the decision reads.
 *
 * @param {{ pull: object, repo: string, main: string, unresolved: boolean }} input `pull` is GitHub's answer for the pull request; `main` the commit `main` is at now
 */
export function viewOf({ pull, repo, main, unresolved }) {
  return {
    open: pull.state === 'open',
    merged: Boolean(pull.merged),
    draft: Boolean(pull.draft),
    sha: pull.head?.sha,
    branch: pull.head?.ref,
    base: pull.base?.ref,
    author: pull.user?.login,
    own: isOwnPull(pull, repo),
    main,
    unresolved: Boolean(unresolved),
  };
}

/**
 * Whether the pull request may be merged at `expected.sha`.
 *
 * @param {ReturnType<typeof viewOf>} view
 * @param {{ sha: string, branch: string, author: string }} expected what the night made: the commit, the branch of the day, and who opened the pull request
 * @returns {{ ok: true } | { ok: false, why: 'merged' | 'closed' | 'not-ours' | 'head-moved' | 'draft' | 'conversation' }}
 */
export function judge(view, expected) {
  if (view.merged) return { ok: false, why: 'merged' };
  if (!view.open) return { ok: false, why: 'closed' };
  // The base is `main` and the author is known: a pull request retargeted, or one whose opener was not read, is not the night's.
  if (!view.own || view.base !== MAIN || view.branch !== expected.branch || view.branch === TRIAL_BRANCH || !expected.author || view.author !== expected.author) return { ok: false, why: 'not-ours' };
  if (view.sha !== expected.sha) return { ok: false, why: 'head-moved' };
  if (view.draft) return { ok: false, why: 'draft' };
  if (view.unresolved) return { ok: false, why: 'conversation' };
  return { ok: true };
}

/**
 * Whether the commit `main` was merged into the branch is the one the night asked for: a merge commit
 * whose two parents are the commit the night made and the `main` it saw, and nothing else.
 *
 * @param {{ parents: string[] }} commit
 */
export const isOurMerge = (commit, { ours, main }) => Array.isArray(commit?.parents) && commit.parents.length === 2 && commit.parents.includes(ours) && commit.parents.includes(main) && ours !== main;
