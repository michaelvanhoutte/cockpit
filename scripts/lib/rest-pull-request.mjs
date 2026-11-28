//
// A pull request as REST returns it, mapped onto the shape the `gh` pull request list
// gave scripts/lib/issue-run.mjs and scripts/issue-cost.mjs, so their reports
// do not change ("Run every GitHub call over REST", issue 2056). REST does not
// return GitHub's closing references, so they are read from the body's closing
// keywords, which GitHub honours only on a pull request into the default branch.
//

/** `close`, `fix` or `resolve` in any tense and case, an optional colon, then `#N`. */
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*#(\d+)/gi;

/** The issue numbers a body closes, in order, each once. */
export function closingIssues(body) {
  const found = [...String(body ?? '').matchAll(CLOSING)].map((match) => Number(match[1]));
  return [...new Set(found)];
}

/** One REST pull request as a `gh` list row. `closingIssuesReferences` is empty for a pull request not into `main`. */
export function fromRest(pr) {
  const base = pr.base?.ref ?? null;
  return {
    number: pr.number,
    headRefName: pr.head?.ref ?? null,
    baseRefName: base,
    state: pr.merged_at ? 'MERGED' : pr.state === 'closed' ? 'CLOSED' : 'OPEN',
    createdAt: pr.created_at ?? null,
    mergedAt: pr.merged_at ?? null,
    closedAt: pr.closed_at ?? null,
    body: pr.body ?? '',
    closingIssuesReferences: base === 'main' ? closingIssues(pr.body).map((number) => ({ number })) : [],
  };
}
