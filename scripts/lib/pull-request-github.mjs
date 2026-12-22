//
// The decisions around the pull request jobs REST has no route for: marking
// ready, listing review threads and resolving one ("Run every GitHub call
// over REST", issue 2056). The cloud serves a `/ccr/` route for each; a desktop
// session gets 404 there and takes GraphQL instead. scripts/pull-request.mjs
// is the I/O; this holds the order, the shapes and the GraphQL text, so
// GraphQL stays in this one module.
//

/** True for the error `gh api` raises on an HTTP 404, read from its message or stderr. */
export function isNotFound(error) {
  return /\(HTTP 404\)/.test(`${error?.stderr ?? ''}\n${error?.message ?? ''}`);
}

/** Runs `cloud`; only on a 404 runs `graphql` instead. Any other error is the caller's, with no fallback. */
export async function cloudThenGraphql({ cloud, graphql }) {
  try {
    return await cloud();
  } catch (error) {
    if (!isNotFound(error)) throw error;
    return graphql();
  }
}

/** The `gh` arguments that send a GraphQL query or mutation. */
export const graphqlArgs = (query, ...fields) => ['api', 'graphql', '-f', `query=${query}`, ...fields];

/** The GraphQL query for a pull request's review threads. */
export const THREADS_QUERY =
  'query($owner:String!,$repo:String!,$n:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved isOutdated path line comments(first:100){nodes{databaseId}}}}}}}';

/** The GraphQL mutation that resolves a thread by its node id. */
export const RESOLVE_MUTATION = 'mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id isResolved}}}';

/** The GraphQL mutation that marks a pull request ready, by its node id. */
export const READY_MUTATION = 'mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{number isDraft}}}';

/** Thread nodes from a whole GraphQL answer or from the bare node list. */
const nodesOf = (graphql) => graphql?.data?.repository?.pullRequest?.reviewThreads?.nodes ?? graphql;

/**
 * The unresolved threads, each `{ path, line, commentId }` with the id of its first comment, from the cloud's list (`resolved`, `comment_ids`) or GraphQL's `reviewThreads` (`isResolved`, `comments.nodes`).
 */
export function unresolvedThreads(source) {
  const threads = Array.isArray(source) ? source : nodesOf(source);
  return threads
    .filter((thread) => !(thread.resolved ?? thread.isResolved))
    .map((thread) => ({
      path: thread.path ?? null,
      line: thread.line ?? null,
      commentId: thread.comment_ids?.[0] ?? thread.comments?.nodes?.[0]?.databaseId ?? null,
    }));
}

/** The GraphQL node id of the thread holding the comment. Throws for a comment in no thread. */
export function threadIdOfComment(source, commentId) {
  const threads = Array.isArray(source) ? source : nodesOf(source);
  const found = threads.find((thread) => (thread.comments?.nodes ?? []).some((comment) => String(comment.databaseId) === String(commentId)));
  if (!found) throw new Error(`Comment ${commentId} is in no review thread of this pull request.`);
  return found.id;
}
