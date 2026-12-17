import { uuidv7 } from '@cockpit/shared';
import { replyAfter, type AssistantConversation, type AssistantEvent, type AssistantReply, type AssistantWhere } from '@cockpit/shared/assistant';
import { NotSignedIn } from '../api/client';
import { BUSY, deleteConversation, followReply, readConversation, sendMessage } from './client';

/**
 * The conversation as one tab holds it: what it has read, the reply it is
 * following, and what it draws ahead of the Worker's answer. Outside React, so
 * a reply's words arriving do not depend on what is drawn.
 */

/** A reply on screen. `trouble` is this tab's own: the message never got there, or the rest of the answer did not get here. */
export type ShownReply = AssistantReply & { trouble?: 'unsent' | 'lost' };

export interface Shown {
  /** `read` once the conversation is here; `failed` where it could not be. */
  standing: 'reading' | 'read' | 'failed';
  replies: ShownReply[];
  earlier: boolean;
  remembersFrom: number | null;
  /** Said over the box until the next message. */
  notice: string | null;
}

const NOTHING: Shown = { standing: 'read', replies: [], earlier: false, remembersFrom: null, notice: null };

/** How often, and how long apart, a broken-off stream is asked for again before the tab says so. */
const REJOINS = 5;
const REJOIN_AFTER_MS = 1000;

export class Chat {
  #shown: Shown = { ...NOTHING, standing: 'reading' };
  #listeners = new Set<() => void>();
  /** What this conversation's requests hang on: ended by New conversation and by closing the column. */
  #requests = new AbortController();
  #conversation: string | null = null;
  #deleting: Promise<unknown> = Promise.resolve();
  #readingEarlier = false;
  readonly #signedOut: () => void;

  constructor(signedOut: () => void = () => {}) {
    this.#signedOut = signedOut;
  }

  shown = () => this.#shown;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  running = () => this.#shown.replies.some((reply) => reply.status === 'running');

  /** Reads the latest of the conversation, and follows the reply being written if there is one. */
  async read(): Promise<void> {
    const { signal } = this.#begin();
    if (this.#shown.standing === 'failed') this.#show({ standing: 'reading' });
    try {
      const read = await readConversation();
      if (signal.aborted) return;
      this.#hold(read, signal);
    } catch (error) {
      if (signal.aborted) return;
      this.#ifSignedOut(error);
      this.#show({ standing: 'failed' });
    }
  }

  /** Shows what was read, and follows the reply being written if there is one. A message that never got there is not in what was read, and stays until it is sent. */
  #hold({ conversation, ...read }: AssistantConversation, signal: AbortSignal): void {
    const unsent = this.#shown.replies.filter((reply) => reply.trouble === 'unsent' && !read.replies.some((one) => one.id === reply.id));
    this.#conversation = conversation;
    this.#show({ ...read, replies: [...read.replies, ...unsent], standing: 'read' });
    const last = read.replies.at(-1);
    if (last?.status === 'running') void this.#rejoin(last.id, signal);
  }

  /** Stops following; the reply itself goes on. */
  close(): void {
    this.#requests.abort();
  }

  async readEarlier(): Promise<void> {
    const first = this.#shown.replies[0];
    if (!this.#shown.earlier || !first || this.#readingEarlier) return;
    this.#readingEarlier = true;
    const { signal } = this.#requests;
    try {
      const { replies, earlier } = await readConversation(first.position);
      if (!signal.aborted) this.#show({ replies: [...replies, ...this.#shown.replies], earlier });
    } catch {
      // Scrolling up again asks again.
    } finally {
      this.#readingEarlier = false;
    }
  }

  /** Sends a message, or says it was not taken, so its text can go back in the box. */
  async send(text: string, where: AssistantWhere): Promise<'taken' | 'busy'> {
    if (this.running()) return 'busy';
    const reply: ShownReply = {
      id: uuidv7(),
      position: (this.#shown.replies.findLast((one) => one.trouble !== 'unsent')?.position ?? 0) + 1,
      asked: text,
      parts: [],
      status: 'running',
      reason: null,
      startedAt: new Date().toISOString(),
      settledAt: null,
    };
    this.#show({ replies: [...this.#shown.replies, reply], notice: null });
    return this.#sendAgain(reply, where);
  }

  /** After trouble of this tab's own: the same message under the same id, so it is answered once, or the same reply looked up again. As `send`, it says whether the message was taken. */
  async again(reply: ShownReply, where: AssistantWhere): Promise<'taken' | 'busy'> {
    if (reply.trouble === 'lost') {
      await this.read();
      return 'taken';
    }
    const { trouble: _over, ...sound } = reply;
    this.#change(reply.id, () => ({ ...sound, status: 'running' }));
    return this.#sendAgain(sound, where);
  }

  async #sendAgain(reply: ShownReply, where: AssistantWhere): Promise<'taken' | 'busy'> {
    // Taken before the wait, so another New conversation during it ends this message with the rest.
    const { signal } = this.#requests;
    await this.#deleting;
    try {
      signal.throwIfAborted();
      const events = await sendMessage({ replyId: reply.id, text: reply.asked, where }, signal);
      if (events !== BUSY) {
        void this.#take(reply.id, events, signal);
        return 'taken';
      }
      this.#show({ replies: this.#shown.replies.filter((one) => one.id !== reply.id) });
      await this.read();
      this.#show({ notice: 'Another answer is being written. Your message is still in the box.' });
      return 'busy';
    } catch (error) {
      if (!signal.aborted) this.#ifSignedOut(error);
      // Also where going offline ended the request. After New conversation it is no longer on screen, and this changes nothing.
      this.#change(reply.id, (was) => ({ ...was, status: 'failed', trouble: 'unsent' }));
      return 'taken';
    }
  }

  /** Empties the chat at once; a deletion that fails brings it back, saying so. */
  async startAgain(): Promise<void> {
    // A message that never got there did not begin a conversation.
    const conversation = this.#conversation ?? this.#shown.replies.find((reply) => reply.trouble !== 'unsent')?.id ?? null;
    this.#begin();
    this.#conversation = null;
    this.#shown = NOTHING;
    this.#show({});
    if (conversation === null) return;
    const deleting = deleteConversation(conversation).catch((error: unknown) => {
      this.#ifSignedOut(error);
      return 'failed' as const;
    });
    this.#deleting = deleting;
    const result = await deleting;
    // Another press since has an outcome of its own, and a closed column has nothing to say.
    if (result === 'deleted' || this.#deleting !== deleting || this.#requests.signal.aborted) return;
    // A message sent meanwhile reads the conversation again by itself, once it is found to stand elsewhere in it.
    const sending = this.#shown.replies.length > 0;
    if (!sending) await this.read();
    if (result === 'failed') this.#show({ notice: 'The conversation could not be deleted. Try New conversation again.' });
    else if (sending) return;
    else if (this.#shown.replies.length > 0) this.#show({ notice: 'This conversation was begun in another tab. Press New conversation again to delete it.' });
  }

  async #take(replyId: string, events: AsyncIterable<AssistantEvent>, signal: AbortSignal): Promise<void> {
    let settled = false;
    try {
      for await (const event of events) {
        if (signal.aborted) return;
        if (event.type === 'reply') {
          // Another place in the conversation than it has here: another tab added to it or began a new one.
          const here = this.#shown.replies.find((reply) => reply.id === replyId);
          if (here && here.position !== event.reply.position) return void this.read();
          this.#show({ remembersFrom: event.remembersFrom });
        }
        this.#change(replyId, (was) => replyAfter(was, event));
        // What was said about this answer being written no longer holds.
        if (event.type === 'settled') this.#show({ notice: null });
        settled = this.#shown.replies.find((reply) => reply.id === replyId)?.status !== 'running';
      }
    } catch {
      // The connection went; the reply itself goes on, so it is followed again.
    }
    if (!settled && !signal.aborted) await this.#rejoin(replyId, signal);
  }

  async #rejoin(replyId: string, signal: AbortSignal): Promise<void> {
    for (let tries = 0; tries < REJOINS && !signal.aborted; tries += 1) {
      if (tries > 0) await new Promise((resolve) => setTimeout(resolve, REJOIN_AFTER_MS));
      const events = await followReply(replyId, signal).catch(() => undefined);
      if (signal.aborted) return;
      if (events) return this.#take(replyId, events, signal);
      // Written to its end, or cut off, since: what was saved says which.
      if (events === null) {
        const read = await readConversation().catch(() => undefined);
        if (signal.aborted) return;
        // Another tab can have asked the next question since, so it is this reply that has to have ended, not the last one.
        if (read && read.replies.find((reply) => reply.id === replyId)?.status !== 'running') return this.#hold(read, signal);
      }
    }
    if (!signal.aborted) this.#change(replyId, (was) => ({ ...was, status: 'failed', trouble: 'lost' }));
  }

  #begin(): AbortController {
    this.#requests.abort();
    this.#requests = new AbortController();
    return this.#requests;
  }

  #change(replyId: string, change: (was: ShownReply) => ShownReply) {
    this.#show({ replies: this.#shown.replies.map((reply) => (reply.id === replyId ? change(reply) : reply)) });
  }

  #show(change: Partial<Shown>) {
    this.#shown = { ...this.#shown, ...change };
    this.#listeners.forEach((listener) => listener());
  }

  #ifSignedOut(error: unknown) {
    if (error instanceof NotSignedIn) this.#signedOut();
  }
}
