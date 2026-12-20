//
// Unit tests for what `pnpm digest:start` decides, run by `node --test` from the Scripts step, like the rest of scripts/lib. What the
// Worker does with the request is apps/api/tests/integration/digest/making-the-digest.test.ts's.
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { lines, readArguments, startDigests, startPath } from './digest-start.mjs';

describe('pnpm digest:start', () => {
  it('needs the address of the person whose digest it starts', () => {
    assert.throws(() => readArguments([]), /--user says whose digest to start/);
    assert.deepEqual(readArguments(['--user', 'a@example.com']), { user: 'a@example.com', workspace: undefined });
    assert.deepEqual(readArguments(['--user', 'a@example.com', '--workspace', 'Work']), { user: 'a@example.com', workspace: 'Work' });
  });

  it('asks at the operator’s digest route, escaping what it was given, and names a Workspace only where one was named', () => {
    assert.equal(startPath({ user: 'a+b@example.com' }), '/v1/operator/digest/start?user=a%2Bb%40example.com');
    assert.equal(startPath({ user: 'a@example.com', workspace: 'Work & play' }), '/v1/operator/digest/start?user=a%40example.com&workspace=Work+%26+play');
  });

  it('says in one line each what became of a digest', () => {
    assert.deepEqual(
      lines({ digests: [{ workspace: 'Work', started: true }, { workspace: 'Home', started: false, why: 'A digest is being made already' }] }),
      ['Work: started', 'Home: not started: A digest is being made already'],
    );
  });

  it('asks with a POST and answers what the Worker said', async () => {
    const asked = [];
    const answer = await startDigests({
      ask: async (method, path) => {
        asked.push([method, path]);
        return { digests: [{ workspace: 'Work', started: true }] };
      },
      args: { user: 'a@example.com' },
    });

    assert.deepEqual(asked, [['POST', '/v1/operator/digest/start?user=a%40example.com']]);
    assert.deepEqual(answer, { digests: [{ workspace: 'Work', started: true }] });
  });

  it('throws where the answer is not a list of digests', async () => {
    await assert.rejects(() => startDigests({ ask: async () => ({ ok: true }), args: { user: 'a@example.com' } }), /not a list of digests/);
  });
});
