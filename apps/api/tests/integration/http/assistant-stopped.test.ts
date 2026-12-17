import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { abortAllDurableObjects, applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import { continuationOf } from '@cockpit/shared/assistant';
import { ACCOUNT_NAME, USER_ID, inTheStore, seedRegister, signInAs, startFromEmpty, storeNamed, withoutTheGuide } from '../seed.js';
import { aReplyId, aWait, answerTo, askedOfClaude, claudeAnswers, continueFrom, conversation, replyIn, sendMessage, stopReply, wordsOf } from '../claude-chat.js';

/**
 * Integration level, through the whole Worker, Claude faked at the network
 * ("Assistant: a reply can't be stopped, and one cut off by a deploy has to be
 * asked again: add Stop and Continue", issue 2407): what Stop ends and keeps,
 * what Claude is sent after it, and what Continue begins.
 */

/**
 * Holds one call of the account's store, from inside it, until the case lets go,
 * so Stop can be pressed while a lookup or the day's money check is under way.
 * Put back after each case.
 */
const putBack: (() => void)[] = [];
async function holdingTheStore(method: 'itemsInFull' | 'assistantMoneyLeft', onCall: number, until: Promise<unknown>): Promise<void> {
  await runInDurableObject(storeNamed(ACCOUNT_NAME), (instance) => {
    // On the class, since a call across objects finds only what the class has.
    const store = Object.getPrototypeOf(instance) as Record<string, (this: unknown, ...asked: unknown[]) => unknown>;
    const real = store[method]!;
    let calls = 0;
    store[method] = async function (...asked) {
      calls += 1;
      if (calls === onCall) await until;
      return real.apply(this, asked);
    };
    putBack.push(() => {
      store[method] = real;
    });
  });
}

const A_LOOKUP = { name: 'find_items', input: {} };

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
  await signInAs(USER_ID);
});

afterEach(() => {
  putBack.splice(0).forEach((undo) => undo());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  env.ANTHROPIC_API_KEY = '';
});

/** Presses Stop, and says when the reply has been told to end, so a case can hold something up until then. */
function stopped(replyId: string): { pressed: Promise<void>; result: Promise<string> } {
  const ended = vi.spyOn(AbortController.prototype, 'abort');
  const result = stopReply(replyId);
  return { pressed: vi.waitFor(() => expect(ended).toHaveBeenCalled()), result };
}

const errorsSaid = () => vi.spyOn(console, 'error').mockImplementation(() => {});
const MORNING = Date.UTC(2026, 11, 17, 8);

/** What the newest request to Claude held, one line a message: who, then each block's words. */
const lastSent = () =>
  askedOfClaude.at(-1)!.messages.map((message) => `${message.role}: ${message.content.map((block) => block.text ?? (block.type === 'tool_result' ? `[result${block.is_error ? ' cut off' : ''}]` : `[${block.type}]`)).join(' | ')}`);
const withoutWhere = (lines: string[]) => lines.map((line) => line.replace(/<where_the_user_is>[\s\S]*?<\/where_the_user_is>/, '<where>'));

describe('Assistant', () => {
  describe('Stop', () => {
    describe('ends a reply at once and keeps what was said', () => {
      it('ends the call during the words, and the words so far stay, read again after a reload', async () => {
        const wait = aWait();
        claudeAnswers({ says: ['Half', ' a reply.'], until: wait.until });
        const replyId = aReplyId();
        const running = await sendMessage('Tell me everything', { replyId });
        await vi.waitFor(async () => expect(wordsOf((await conversation()).replies[0]!)).toBe('Half'));

        expect(await stopReply(replyId)).toBe('stopped');

        const stopped = await replyIn(running);
        expect([stopped.status, wordsOf(stopped)]).toEqual(['stopped', 'Half']);
        wait.letGo();
        expect((await conversation()).replies).toMatchObject([{ id: replyId, status: 'stopped', parts: [{ kind: 'words', text: 'Half' }] }]);
        expect(askedOfClaude).toHaveLength(1);
      });

      it('counts the call it ended in the day’s dollar, as New conversation does', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: MORNING });
        errorsSaid();
        claudeAnswers({ says: ['Yes.'], tokens: { in: 0, out: 99_900 } });
        await answerTo('One');
        const wait = aWait();
        claudeAnswers({ until: wait.until });
        const replyId = aReplyId();
        await sendMessage('Two', { replyId });
        await vi.waitFor(() => expect(askedOfClaude).toHaveLength(1));
        vi.setSystemTime(MORNING + 10_000);

        await stopReply(replyId);
        wait.letGo();

        expect(await answerTo('Three')).toMatchObject({ reason: 'spent' });
      });

      it('between two calls, makes no further call to Claude, and the lookup it was waiting on is kept', async () => {
        const held = aWait();
        claudeAnswers({ says: ['Looking.'], looksUp: A_LOOKUP }, { says: ['Never said.'] });
        // The second call is the store's second check of the day's money: held, it is the moment between the two calls.
        await holdingTheStore('assistantMoneyLeft', 2, held.until);
        const replyId = aReplyId();
        const running = await sendMessage('What is here?', { replyId });
        await vi.waitFor(async () => expect((await conversation()).replies[0]!.parts.map((part) => part.kind)).toEqual(['words', 'lookup']));

        const stopping = stopped(replyId);
        await stopping.pressed;
        held.letGo();

        expect(await stopping.result).toBe('stopped');
        expect(await replyIn(running)).toMatchObject({ status: 'stopped' });
        expect(askedOfClaude).toHaveLength(1);

        claudeAnswers({ says: ['Now.'] });
        expect(await answerTo('Something else')).toMatchObject({ status: 'done' });
        // The lookup was answered before Stop, so nothing is left unanswered, and a new message is read in order.
        expect(withoutWhere(lastSent())).toEqual([
          'user: <where> | What is here?',
          'assistant: Looking. | [tool_use]',
          // One message after the model's, as the API takes it: the lookup's answer, then the new question.
          'user: [result] | Your answer to the message before this one was cut off. Leave that one; answer only what follows. | <where> | Something else',
        ]);
      });

      it('during a lookup, ends the reply once it is made, and calls Claude no more', async () => {
        const held = aWait();
        claudeAnswers({ says: ['Looking.'], looksUp: { name: 'read_items', input: { ids: ['018f0000-0000-7000-8000-000000000001'] } } }, { says: ['Never said.'] });
        await holdingTheStore('itemsInFull', 1, held.until);
        const replyId = aReplyId();
        const running = await sendMessage('What is here?', { replyId });
        await vi.waitFor(async () => expect((await conversation()).replies[0]!.parts.map((part) => `${part.kind}`)).toEqual(['words', 'lookup']));

        const stopping = stopped(replyId);
        await stopping.pressed;
        held.letGo();

        expect(await stopping.result).toBe('stopped');
        expect(await replyIn(running)).toMatchObject({ status: 'stopped' });
        expect(askedOfClaude).toHaveLength(1);
      });

      it('does nothing once the reply has ended, and when pressed twice stops it once', async () => {
        claudeAnswers({ says: ['Done.'] });
        const { id } = await answerTo('Quick one');
        expect(await stopReply(id)).toBe('nothing');
        expect((await conversation()).replies).toMatchObject([{ status: 'done' }]);

        const wait = aWait();
        claudeAnswers({ says: ['Half', ' a reply.'], until: wait.until });
        const replyId = aReplyId();
        await sendMessage('Slow one', { replyId });
        const both = await Promise.all([stopReply(replyId), stopReply(replyId)]);
        wait.letGo();
        expect(both.toSorted()).toEqual(['nothing', 'stopped']);
        expect((await conversation()).replies.at(-1)).toMatchObject({ status: 'stopped' });
      });

      it('is for the reply it names: a Stop that arrives late does not end the next one', async () => {
        claudeAnswers({ says: ['Done.'] });
        const { id: first } = await answerTo('One');
        const wait = aWait();
        claudeAnswers({ says: ['Half', ' a reply.'], until: wait.until });
        const second = aReplyId();
        await sendMessage('Two', { replyId: second });

        expect(await stopReply(first)).toBe('nothing');
        wait.letGo();
        expect((await replyIn(await sendMessage('Two', { replyId: second }))).status).toBe('done');
      });

      it('is followed by a new message that is answered, with the words so far among what Claude reads', async () => {
        const wait = aWait();
        claudeAnswers({ says: ['Half', ' a reply.'], until: wait.until });
        const replyId = aReplyId();
        await sendMessage('Tell me everything', { replyId });
        await vi.waitFor(async () => expect(wordsOf((await conversation()).replies[0]!)).toBe('Half'));
        await stopReply(replyId);
        wait.letGo();

        claudeAnswers({ says: ['Here.'] });
        expect(await answerTo('Another thing')).toMatchObject({ status: 'done', position: 2 });
        expect(withoutWhere(lastSent())).toEqual(['user: <where> | Tell me everything', 'assistant: Half', 'user: <where> | Another thing']);
      });
    });
  });

  describe('Continue', () => {
    /**
     * A reply a deploy cut off in its second call to Claude, so what was saved is
     * its first words and a lookup that was answered; the second call's own words
     * are lost, as a hard stop loses the message being written. Only read as
     * interrupted once the conversation is.
     */
    const interrupted = async (asked = 'Tell me everything') => {
      const wait = aWait();
      claudeAnswers({ says: ['Half'], looksUp: A_LOOKUP }, { says: [' Never saved.'], until: wait.until });
      const replyId = aReplyId();
      await sendMessage(asked, { replyId });
      await vi.waitFor(() => expect(askedOfClaude).toHaveLength(2));
      await abortAllDurableObjects();
      expect((await conversation()).replies.at(-1)).toMatchObject({ id: replyId, status: 'interrupted' });
      wait.letGo();
      return replyId;
    };

    describe('goes on from what was saved, in a reply of its own', () => {
      it('begins a new reply that has read the first part, and does not tell Claude to leave the question', async () => {
        const from = await interrupted();
        claudeAnswers({ says: [' And the rest.'] });

        const reply = await replyIn(await continueFrom(from));

        expect(reply).toMatchObject({ id: continuationOf(from), position: 2, asked: '', status: 'done' });
        expect(wordsOf(reply)).toBe(' And the rest.');
        expect(askedOfClaude).toHaveLength(1);
        expect(withoutWhere(lastSent())).toEqual([
          'user: <where> | Tell me everything',
          'assistant: Half | [tool_use]',
          'user: [result] | <where> | Your last answer was cut off. Go on from where it stopped, and do not repeat what you already wrote. If it had not answered yet, answer the question.',
        ]);
        expect((await conversation()).replies).toMatchObject([{ id: from, status: 'interrupted' }, { id: continuationOf(from), status: 'done' }]);
      });

      it('answers a lookup that was under way when it was cut off with a failure, so the order Claude reads is valid', async () => {
        const from = await interrupted();
        // What a deploy leaves when it ends a reply between asking for a lookup and saving its answer.
        await inTheStore((sql) => sql.exec(`DELETE FROM assistant_messages WHERE reply_id = ? AND role = 'tools'`, from));

        claudeAnswers({ says: ['Here it is.'] });
        expect(await replyIn(await continueFrom(from))).toMatchObject({ status: 'done' });

        const sent = askedOfClaude.at(-1)!.messages;
        expect(sent.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
        expect(sent[1]!.content.map((block) => block.type)).toEqual(['text', 'tool_use']);
        expect(sent[2]!.content.map((block) => [block.type, block.is_error])).toEqual([
          ['tool_result', true],
          ['text', undefined],
          ['text', undefined],
        ]);
        expect(JSON.stringify(sent)).not.toContain('Leave that one');
      });

      it('after Claude could not be reached, goes on from the same words, in a reply of its own that two tabs begin once', async () => {
        errorsSaid();
        const from = await interrupted();
        claudeAnswers('unreachable');
        const failed = await replyIn(await continueFrom(from));
        expect(failed).toMatchObject({ id: continuationOf(from), status: 'failed', reason: 'unreachable' });

        claudeAnswers({ says: [' And the rest.'] });
        const [one, other] = await Promise.all([continueFrom(failed.id), continueFrom(failed.id)]);
        const [first, second] = await Promise.all([replyIn(one), replyIn(other)]);

        expect([first.id, second.id]).toEqual([continuationOf(failed.id), continuationOf(failed.id)]);
        expect(first.id).toBe(`${from}.continued2`);
        expect(first).toMatchObject({ status: 'done', position: 3 });
        expect(askedOfClaude).toHaveLength(1);
        expect(JSON.stringify(askedOfClaude[0])).not.toContain('Leave that one');
        // The first question is still what Claude reads, and the failed attempt stays in the conversation.
        expect(withoutWhere(lastSent())[0]).toBe('user: <where> | Tell me everything');
        expect((await conversation()).replies.map((reply) => reply.status)).toEqual(['interrupted', 'failed', 'done']);
      });

      it('is refused after a failed reply that did not go on from another', async () => {
        errorsSaid();
        claudeAnswers('unreachable');
        const { id } = await answerTo('Anyone there?');
        expect((await conversation()).replies.at(-1)).toMatchObject({ id, status: 'failed' });
        expect((await continueFrom(id)).status).toBe(409);
      });

      it('pressed in two tabs begins one reply, and the second tab gets that one', async () => {
        const from = await interrupted();
        const wait = aWait();
        claudeAnswers({ says: [' The', ' rest.'], until: wait.until });

        const [one, other] = await Promise.all([continueFrom(from), continueFrom(from)]);
        wait.letGo();

        const [first, second] = await Promise.all([replyIn(one), replyIn(other)]);
        expect([first.id, second.id]).toEqual([continuationOf(from), continuationOf(from)]);
        expect(askedOfClaude).toHaveLength(1);
        expect((await conversation()).replies).toHaveLength(2);

        // And once it is over, a late press finds it as it ended.
        expect(await replyIn(await continueFrom(from))).toMatchObject({ id: continuationOf(from), status: 'done', position: 2 });
        expect(askedOfClaude).toHaveLength(1);
      });

      it('says the day is spent, begins nothing and leaves Continue standing, until the next day', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: MORNING });
        errorsSaid();
        const from = await interrupted('And one more');
        await runInDurableObject(storeNamed(ACCOUNT_NAME), (store) => (store as unknown as { assistantSpent(at: string, dollars: number): void }).assistantSpent(new Date().toISOString(), 5));
        const asked = askedOfClaude.length;

        const refused = await continueFrom(from);

        expect([refused.status, await refused.json()]).toEqual([429, expect.objectContaining({ spent: true })]);
        expect(askedOfClaude).toHaveLength(asked);
        expect((await conversation()).replies.at(-1)).toMatchObject({ id: from, status: 'interrupted' });

        vi.setSystemTime(Date.UTC(2026, 11, 18, 0, 0, 1));
        claudeAnswers({ says: ['Good morning.'] });
        expect(await replyIn(await continueFrom(from))).toMatchObject({ status: 'done' });
      });

      it('is refused for a reply that is not the last one, or is not interrupted', async () => {
        claudeAnswers({ says: ['Done.'] });
        const { id: done } = await answerTo('One');
        const refused = await continueFrom(done);
        expect([refused.status, await refused.json()]).toEqual([409, expect.objectContaining({ cannot: true })]);

        const from = await interrupted();
        claudeAnswers({ says: ['Fresh.'] });
        await answerTo('Something new');
        expect((await continueFrom(from)).status).toBe(409);
        expect(await conversation()).toMatchObject({ replies: [{ id: done }, { id: from }, { asked: 'Something new' }] });
      });
    });
  });
});
