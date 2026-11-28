#!/usr/bin/env node
//
// The pull request jobs a session needs more than one call for, all over REST
// so they work in a cloud session as on desktop. The three REST has no route for
// (ready, threads, resolve) go through scripts/lib/pull-request-github.mjs: the
// cloud's `/ccr/` route first, GraphQL when GitHub answers 404 to it.
//
// Usage:
//   node scripts/pull-request.mjs <number> body            write the session record into the body
//   node scripts/pull-request.mjs <number> ready           take the pull request out of draft
//   node scripts/pull-request.mjs <number> threads         the unresolved review threads
//   node scripts/pull-request.mjs <number> resolve <comment id>   resolve the thread holding a comment
//
// `body` is the same write-back scripts/ci-wait.mjs does after a wait; run it
// after every push, and on opening and readying the pull request. `threads` prints one
// line per unresolved thread, `<comment id> <path>:<line>`; reply to that
// comment id, then resolve it. Exit 0 done, 1 refused (a comment in no thread),
// 2 could not. Run it from inside the repository.
//

import { gh, readPull, writeRecordToBody } from './lib/gh.mjs';
import { cloudThenGraphql, READY_MUTATION, RESOLVE_MUTATION, THREADS_QUERY, threadIdOfComment, unresolvedThreads } from './lib/pull-request-github.mjs';

const [number, command, argument] = process.argv.slice(2);
const usage = 'Usage: node scripts/pull-request.mjs <number> body | ready | threads | resolve <comment id>';
if (!/^\d+$/.test(number ?? '') || !['body', 'ready', 'threads', 'resolve'].includes(command) || (command === 'resolve') !== /^\d+$/.test(argument ?? '')) {
  console.error(usage);
  process.exit(2);
}

const api = (path, ...more) => gh(['api', `repos/{owner}/{repo}/pulls/${number}${path}`, ...more]);
const graphql = (query, ...fields) => JSON.parse(gh(['api', 'graphql', '-f', `query=${query}`, ...fields]));
const threadsOverGraphql = () => graphql(THREADS_QUERY, '-F', 'owner={owner}', '-F', 'repo={repo}', '-F', `n=${number}`);

try {
  if (command === 'body') {
    writeRecordToBody(number);
    console.log(`Wrote the session record into pull request ${number}'s body.`);
  } else if (command === 'ready') {
    await cloudThenGraphql({
      cloud: () => api('/ccr/ready_for_review', '-X', 'POST'),
      graphql: () => graphql(READY_MUTATION, '-F', `id=${readPull(number).node_id}`),
    });
    console.log(`Pull request ${number} is ready for review.`);
  } else if (command === 'threads') {
    const found = await cloudThenGraphql({
      cloud: () => JSON.parse(api('/ccr/review_threads')),
      graphql: threadsOverGraphql,
    });
    const open = unresolvedThreads(found);
    if (open.length === 0) console.log('No unresolved review threads.');
    for (const thread of open) console.log(`${thread.commentId}\t${thread.path}:${thread.line ?? '?'}`);
  } else {
    await cloudThenGraphql({
      cloud: () => api(`/ccr/comments/${argument}/resolve`, '-X', 'POST'),
      graphql: () => graphql(RESOLVE_MUTATION, '-F', `id=${threadIdOfComment(threadsOverGraphql(), argument)}`),
    });
    console.log(`Resolved the thread holding comment ${argument}.`);
  }
} catch (error) {
  console.error(error?.message ?? error);
  process.exit(/is in no review thread/.test(error?.message ?? '') ? 1 : 2);
}
