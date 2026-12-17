import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { applyD1Migrations, env, runDurableObjectAlarm } from 'cloudflare:test';
import { asUser, seedRegister, signInAs, startFromEmpty } from '../seed.js';
import { aReplyId, aWait, claudeAnswers, conversation, follow, replyIn, runner, sendMessage, wordsOf } from '../claude-chat.js';

/**
 * A reply that outlives the tab that asked for it ("Assistant: Claude's own app
 * can't see where you are in Cockpit: ask from a chat beside the Dashboard and
 * get an answer about your Items", issue 2406). Run on Cloudflare's simulation
 * before a merge (tests/on-cloudflare.ts), because it leans on an object that
 * goes on working once its caller has gone and on streams that cross from it.
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await signInAs();
});

afterEach(() => {
  vi.unstubAllGlobals();
  env.ANTHROPIC_API_KEY = '';
});

describe('Assistant', () => {
  describe('a reply goes on without its tab, and any tab can follow it', () => {
    it('is saved whole when the tab that asked leaves halfway', async () => {
      const wait = aWait();
      claudeAnswers({ says: ['The first half', ' and the second.'], until: wait.until });
      const replyId = aReplyId();

      const asked = await sendMessage('Tell me both halves', { replyId });
      const reading = asked.body!.getReader();
      await reading.read();
      await reading.cancel();
      // What wakes the runner while nobody is calling finds it busy, and leaves it to it.
      expect(await runDurableObjectAlarm(runner())).toBe(true);
      wait.letGo();

      await vi.waitFor(async () => {
        const [reply] = (await conversation()).replies;
        expect(reply).toMatchObject({ id: replyId, status: 'done' });
        expect(wordsOf(reply!)).toBe('The first half and the second.');
      });
      expect((await follow(replyId)).status).toBe(404);
    });

    it('gives a tab opened halfway the words so far and then the rest, and two tabs all of it', async () => {
      const wait = aWait();
      claudeAnswers({ says: ['The first half', ' and the second.'], until: wait.until });
      const replyId = aReplyId();
      const asked = await sendMessage('Tell me both halves', { replyId });
      await vi.waitFor(async () => expect(wordsOf((await conversation()).replies[0]!)).toBe('The first half'));

      const joined = await Promise.all([follow(replyId), follow(replyId)]);
      wait.letGo();

      const replies = await Promise.all([asked, ...joined].map(replyIn));
      expect(replies.map(wordsOf)).toEqual(Array(3).fill('The first half and the second.'));
      expect(replies.map((reply) => reply.status)).toEqual(['done', 'done', 'done']);
    });

    it('leaves the rest of Cockpit answering while it waits', async () => {
      const wait = aWait();
      claudeAnswers({ says: ['One moment', '.'], until: wait.until });
      const asked = await sendMessage('Take your time');
      expect((await asUser('http://cockpit.test/v1/workspaces')).status).toBe(200);
      wait.letGo();
      expect((await replyIn(asked)).status).toBe('done');
    });
  });
});
