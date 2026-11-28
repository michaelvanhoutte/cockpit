import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { cloudThenGraphql, threadIdOfComment, unresolvedThreads } from './pull-request-github.mjs';

const notFound = Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' });

describe('Ready, threads and resolve use the cloud route first and GraphQL only when GitHub answers 404 to it', () => {
  const attempt = async (cloud) => {
    const calls = [];
    const outcome = await cloudThenGraphql({
      cloud: async () => {
        calls.push('cloud');
        return cloud();
      },
      graphql: async () => {
        calls.push('graphql');
        return 'from graphql';
      },
    }).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    return { calls, ...outcome };
  };

  it('success: its answer is used, GraphQL never called', async () => {
    const { calls, value } = await attempt(() => 'from cloud');
    assert.deepEqual(calls, ['cloud']);
    assert.equal(value, 'from cloud');
  });

  it('404: the GraphQL query or mutation is used', async () => {
    const { calls, value } = await attempt(() => {
      throw notFound;
    });
    assert.deepEqual(calls, ['cloud', 'graphql']);
    assert.equal(value, 'from graphql');
  });

  it('404 reported only on stderr: still the fallback', async () => {
    const { calls } = await attempt(() => {
      throw Object.assign(new Error('Command failed'), { stderr: 'gh: Not Found (HTTP 404)\n' });
    });
    assert.deepEqual(calls, ['cloud', 'graphql']);
  });

  it('any other error: the error is reported, no fallback', async () => {
    const { calls, error } = await attempt(() => {
      throw Object.assign(new Error('gh: Forbidden (HTTP 403)'), { stderr: 'HTTP 403' });
    });
    assert.deepEqual(calls, ['cloud']);
    assert.match(error.message, /403/);
  });
});

describe('Review threads read the same from either route', () => {
  const cloud = [
    { resolved: true, outdated: false, path: 'a.ts', line: 1, comment_ids: [10, 11] },
    { resolved: false, outdated: false, path: 'b.ts', line: 7, comment_ids: [20, 21] },
  ];
  const graphql = {
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            nodes: [
              { id: 'T1', isResolved: true, isOutdated: false, path: 'a.ts', line: 1, comments: { nodes: [{ databaseId: 10 }, { databaseId: 11 }] } },
              { id: 'T2', isResolved: false, isOutdated: false, path: 'b.ts', line: 7, comments: { nodes: [{ databaseId: 20 }, { databaseId: 21 }] } },
            ],
          },
        },
      },
    },
  };
  const open = [{ path: 'b.ts', line: 7, commentId: 20 }];

  it('cloud shape, one resolved and one open: the open one only', () => {
    assert.deepEqual(unresolvedThreads(cloud), open);
  });

  it('GraphQL shape, the same threads: the same list', () => {
    assert.deepEqual(unresolvedThreads(graphql), open);
  });

  it('resolve by a comment id: the thread holding that comment', () => {
    assert.equal(threadIdOfComment(graphql, 21), 'T2');
  });

  it('a comment id in no thread is refused', () => {
    assert.throws(() => threadIdOfComment(graphql, 99), /no review thread/);
  });
});
