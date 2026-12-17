import { DurableObject } from 'cloudflare:workers';
import {
  replyAfter,
  type AssistantConversation,
  type AssistantEvent,
  type AssistantFailure,
  type AssistantMessage,
  type AssistantReply,
  type AssistantReplyStatus,
  type AssistantWhere,
  continuationOf,
} from '@cockpit/shared/assistant';
import type { ReplyBegun } from '../accounts/assistant.js';
import { openAccount, type Account } from '../accounts/index.js';
import { AssistantBrokeOff, type AssistantAi } from '../ai/assistant-ai.js';
import { assistantAiFor } from '../ai/index.js';
import type { SpokenMessage } from '../ai/prompts/assistant.v2.js';
import { LOOKUPS_PER_REPLY_CHARACTERS, fitted, shownReply, whereOf, type SaidPart } from '../domain/assistant.js';
import type { Env } from '../env.js';
import type { ReplyRunnerRpc } from './rpc.js';
import { assistantTools, lookUp } from './tools.js';

/** The most calls to Claude one reply may make. The last is offered no lookup, so it has to answer. */
export const CALLS_PER_REPLY = 25;

/** How often a running reply is checked on, in milliseconds: well inside the 70 seconds after which Cloudflare may let an object go that nobody is calling. */
const STAY_AWAKE_MS = 30_000;

interface Running {
  reply: AssistantReply;
  remembersFrom: number | null;
  listeners: Set<ReadableByteStreamController>;
  /** The listeners that are also told what the tab is to do: the one stream of the tab that sent the message or pressed Continue. */
  acting: Set<ReadableByteStreamController>;
  abort: AbortController;
  /** Settles once the reply has written the last it will write. */
  finished: Promise<void>;
}

/** Why a reply ended short, as the chat says it. */
class EndedShort extends Error {
  constructor(readonly reason: AssistantFailure) {
    super(reason);
  }
}

/**
 * Where the assistant's replies run, one object per account and one reply at a
 * time ("Assistant: Claude's own app can't see where you are in Cockpit: ask
 * from a chat beside the Dashboard and get an answer about your Items", issue
 * 2406). Apart from the account's store, so a reply that waits on Claude for a
 * minute never holds up a change to an Item; and not in the request that asked,
 * so it goes on when the tab is closed.
 *
 * **It keeps nothing of its own.** The conversation is in the account's store,
 * written as each call ends. What a deploy loses is the reply's end, and the
 * next read of the conversation marks it interrupted.
 */
export class ReplyRunner extends DurableObject<Env> implements ReplyRunnerRpc {
  #running: Running | null = null;
  /** What begins, reads or deletes the conversation goes one after another, so a read never meets a reply saved but not yet held here. */
  #turn: Promise<unknown> = Promise.resolve();

  async conversation(accountName: string, before: number | null): Promise<AssistantConversation> {
    return this.#inTurn(async () => {
      const account = await openAccount(this.env, accountName);
      const held = this.#running;
      const read = await account.assistant.conversation(before, held?.reply.id ?? null);
      return { ...read, replies: read.replies.map((reply) => (held && reply.id === held.reply.id ? held.reply : reply)) };
    });
  }

  async send(accountName: string, message: AssistantMessage): Promise<{ busy: true } | { busy: false; stream: ReadableStream<Uint8Array> }> {
    return this.#inTurn(async () => {
      const held = this.#running;
      if (held) return held.reply.id === message.replyId ? { busy: false as const, stream: this.#listen(held) } : { busy: true as const };

      const account = await openAccount(this.env, accountName);
      const begun = await account.assistant.replyBegun(message);
      if (!begun.begun) return { busy: false as const, stream: justThis({ type: 'reply', reply: begun.reply, remembersFrom: begun.remembersFrom }) };

      return { busy: false as const, stream: this.#start(account, accountName, begun) };
    });
  }

  /** Begins running a reply that was just saved, and returns the stream of it. */
  #start(account: Account, accountName: string, begun: Extract<ReplyBegun, { begun: true }>): ReadableStream<Uint8Array> {
    const running: Running = {
      reply: shownReply(begun.reply, begun.said),
      remembersFrom: begun.remembersFrom,
      listeners: new Set(),
      acting: new Set(),
      abort: new AbortController(),
      finished: Promise.resolve(),
    };
    this.#running = running;
    // The tab that sent the message is the one that does what the answer asks of it.
    const stream = this.#listen(running, true);
    running.finished = this.#run(account, accountName, running, begun.said);
    this.ctx.waitUntil(running.finished);
    return stream;
  }

  async continueReply(
    accountName: string,
    from: string,
    where: AssistantWhere,
  ): Promise<{ refused: 'busy' | 'cannot' | 'spent'; stream?: undefined } | { refused?: undefined; stream: ReadableStream<Uint8Array> }> {
    return this.#inTurn(async () => {
      const held = this.#running;
      if (held) return held.reply.id === continuationOf(from) ? { stream: this.#listen(held) } : { refused: 'busy' as const };

      const account = await openAccount(this.env, accountName);
      const begun = await account.assistant.replyContinued(from, where);
      if (begun.reply === null) return { refused: begun.why };
      if (!begun.begun) return { stream: justThis({ type: 'reply', reply: begun.reply, remembersFrom: begun.remembersFrom }) };
      return { stream: this.#start(account, accountName, begun) };
    });
  }

  async follow(replyId: string): Promise<{ stream: ReadableStream<Uint8Array> } | null> {
    return this.#inTurn(async () => (this.#running?.reply.id === replyId ? { stream: this.#listen(this.#running) } : null));
  }

  async newConversation(accountName: string, conversation: string): Promise<'deleted' | 'nothing'> {
    return this.#inTurn(async () => {
      const account = await openAccount(this.env, accountName);
      const deleted = await account.assistant.conversationDeleted(conversation);
      // Its reply finds its row gone and writes no more, so the order does not matter to the store.
      if (deleted === 'deleted') await this.#stopped();
      return deleted;
    });
  }

  async stop(): Promise<void> {
    await this.#inTurn(() => this.#stopped());
  }

  async stopReply(replyId: string): Promise<'stopped' | 'nothing'> {
    return this.#inTurn(async () => {
      // Only the reply the tab means: a Stop that arrives late must not end the next one.
      if (this.#running?.reply.id !== replyId) return 'nothing';
      await this.#stopped();
      return 'stopped';
    });
  }

  /** Nothing is due: being called is what keeps the object alive while a reply waits on Claude and no tab listens. */
  override async alarm(): Promise<void> {
    if (this.#running) await this.ctx.storage.setAlarm(Date.now() + STAY_AWAKE_MS);
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.#turn.then(work);
    this.#turn = mine.catch(() => {});
    return mine;
  }

  async #stopped(): Promise<void> {
    this.#running?.abort.abort();
    await this.#running?.finished;
  }

  /** Runs one reply to its end. Never rejects: whatever goes wrong is the reply's own ending. */
  async #run(account: Account, accountName: string, running: Running, said: SpokenMessage[]): Promise<void> {
    let status: AssistantReplyStatus = 'done';
    let reason: AssistantFailure | null = null;
    try {
      await this.ctx.storage.setAlarm(Date.now() + STAY_AWAKE_MS);
      const ai = assistantAiFor(this.env);
      if (!ai) throw new EndedShort('no-key');
      await this.#answer(ai, account, accountName, running, said);
    } catch (error) {
      if (running.abort.signal.aborted) {
        status = 'stopped';
      } else {
        status = 'failed';
        reason = error instanceof EndedShort || error instanceof AssistantBrokeOff ? error.reason : 'error';
        const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
        console.error(
          JSON.stringify({
            level: 'error',
            message: `an assistant reply failed (${reason}): ${cause instanceof Error ? cause.message : String(cause)}`,
            data: { replyId: running.reply.id, reason },
          }),
        );
      }
    }
    const settledAt = await account.assistant
      .replySettled(running.reply.id, status, reason)
      .then((settled) => settled.settledAt)
      .catch((error: unknown) => {
        // Left saved as running, which the next read of the conversation marks interrupted.
        console.error(JSON.stringify({ level: 'error', message: `an assistant reply's end was not saved: ${String(error)}`, data: { replyId: running.reply.id } }));
        return new Date().toISOString();
      });
    if (this.#running === running) this.#running = null;
    this.#tell(running, { type: 'settled', status, reason, settledAt });
    for (const listener of running.listeners) end(listener);
    running.listeners.clear();
    running.acting.clear();
    await this.ctx.storage.deleteAlarm();
  }

  /** Asks Claude, looks up what it asks for and asks again, until it has answered. Each message is saved as it ends. */
  async #answer(ai: AssistantAi, account: Account, accountName: string, running: Running, said: SpokenMessage[]): Promise<void> {
    const { signal } = running.abort;
    const { id: replyId, position: replyPosition } = running.reply;
    const tools = await assistantTools(account);
    const where = whereOf(said, replyPosition);
    const save = async (role: 'assistant' | 'tools', content: SaidPart[]) => {
      if (content.length > 0 && (await account.assistant.said(replyId, [{ role, content }])) === 'gone') {
        running.abort.abort();
        signal.throwIfAborted();
      }
    };

    let left = LOOKUPS_PER_REPLY_CHARACTERS;
    for (let call = 1; call <= CALLS_PER_REPLY; call += 1) {
      signal.throwIfAborted();
      if (!(await account.assistant.moneyLeft(new Date().toISOString()))) throw new EndedShort('spent');
      signal.throwIfAborted();

      const heard = new Map<number, string>();
      const answer = await ai
        .answer({
          accountName,
          said,
          tools,
          last: call === CALLS_PER_REPLY,
          signal,
          heard: (block, text) => {
            heard.set(block, (heard.get(block) ?? '') + text);
            this.#tell(running, { type: 'words', part: `${call}-${block}`, text });
          },
          cost: (dollars) => account.assistant.spent(new Date().toISOString(), dollars),
        })
        .catch(async (error: unknown) => {
          // The words that came are on the screen already, so they are kept.
          await save('assistant', [...heard.values()].filter((text) => text.trim() !== '').map((text) => ({ type: 'text', text })));
          throw error;
        });

      const ends = { 'too-long': 'too-long', declined: 'declined' } as const;
      const lookups = answer.ended === 'lookups' ? answer.content.filter((part) => part.type === 'tool_use') : [];
      await save('assistant', answer.ended === 'lookups' ? answer.content : answer.content.filter((part) => part.type === 'text'));
      if (answer.ended === 'too-long' || answer.ended === 'declined') throw new EndedShort(ends[answer.ended]);
      if (lookups.length === 0) return;

      const results: SaidPart[] = [];
      for (const { id, name, input } of lookups) {
        // Stopped between two lookups: no more are made, and the ones asked for stay unanswered, which what Claude is next sent says.
        signal.throwIfAborted();
        this.#tell(running, { type: 'part', part: { kind: 'lookup', id, tool: name, state: 'running' } });
        const found = fitted(await lookUp(account, this.env.APP_ORIGIN, name, input, new Date(), where), left);
        left -= found.text.length;
        const shows = found.failed ? undefined : found.shows;
        const act = found.failed ? undefined : found.act;
        this.#tell(running, { type: 'part', part: shows ? { ...shows, id } : { kind: 'lookup', id, tool: name, state: found.failed ? 'failed' : 'done' } });
        // Not kept in the reply and not sent to a tab that only follows: it is done once, by the tab that asked.
        if (act) this.#tellActing(running, { type: 'act', id, act });
        results.push({ type: 'tool_result', toolUseId: id, text: found.text, failed: found.failed, ...(shows ? { shows } : {}) });
      }
      await save('tools', results);
      said = [
        ...said,
        { replyPosition, role: 'assistant', content: answer.content, asSent: answer.asSent },
        { replyPosition, role: 'tools', content: results },
      ];
    }
  }

  /** Takes one event into the reply and passes it to every tab that listens. */
  #tell(running: Running, event: AssistantEvent): void {
    running.reply = replyAfter(running.reply, event);
    for (const listener of running.listeners) {
      try {
        // Written out for each tab, since a stream of bytes takes the bytes it is given and leaves none for the next.
        listener.enqueue(asBytes(event));
      } catch {
        running.listeners.delete(listener);
      }
    }
  }

  /** Passes an event to the tab that acts, and to no other: what it asks of a tab is done once, where the message was sent. */
  #tellActing(running: Running, event: AssistantEvent): void {
    for (const listener of running.acting) {
      try {
        listener.enqueue(asBytes(event));
      } catch {
        running.acting.delete(listener);
        running.listeners.delete(listener);
      }
    }
  }

  #listen(running: Running, acts = false): ReadableStream<Uint8Array> {
    let mine: ReadableByteStreamController;
    // A byte stream, the only kind that crosses from one object to another.
    return new ReadableStream({
      type: 'bytes',
      start: (controller) => {
        mine = controller;
        mine.enqueue(asBytes({ type: 'reply', reply: running.reply, remembersFrom: running.remembersFrom }));
        running.listeners.add(mine);
        if (acts) running.acting.add(mine);
      },
      cancel: () => {
        running.listeners.delete(mine);
        running.acting.delete(mine);
      },
    });
  }
}

function asBytes(event: AssistantEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

/** A stream of one event, for a reply already settled. */
function justThis(event: AssistantEvent): ReadableStream<Uint8Array> {
  return new ReadableStream({
    type: 'bytes',
    start(controller) {
      controller.enqueue(asBytes(event));
      controller.close();
    },
  });
}

function end(listener: ReadableByteStreamController): void {
  try {
    listener.close();
  } catch {
    // The tab had already gone.
  }
}
