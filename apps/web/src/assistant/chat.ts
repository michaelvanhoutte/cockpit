import { uuidv7 } from '@cockpit/shared';
import {
  continuationOf,
  isContinuation,
  replyAfter,
  type AssistantAct,
  type AssistantConversation,
  type AssistantEvent,
  type AssistantKeptItem,
  type AssistantReply,
  type AssistantWhere,
} from '@cockpit/shared/assistant';
import { NotSignedIn } from '../api/client';
import { timeOfDayLabel } from '../dateFormat';
import { BUSY, answerCard, continueReply, deleteConversation, followReply, readConversation, sendMessage, stopReply } from './client';

/**
 * The conversation as one tab holds it: what it has read, the reply it is
 * following, and what it draws ahead of the Worker's answer. Outside React, so
 * a reply's words arriving do not depend on what is drawn.
 */

/** A reply on screen. `trouble` is this tab's own: the message never got there, or the rest of the answer did not get here. */
export type ShownReply = AssistantReply & {
  trouble?: 'unsent' | 'lost';
  /** The files this tab sent it with, shown from here until the Worker has them and sent again with the message after trouble (issue 2411). */
  attached?: readonly File[];
};

/** What became of a message: taken, not taken because another reply runs, or its files refused, with why. Not taken, it goes back in the box. */
export type Sent = 'taken' | 'busy' | { refused: string };

export interface Shown {
  /** `read` once the conversation is here; `failed` where it could not be. */
  standing: 'reading' | 'read' | 'failed';
  replies: ShownReply[];
  earlier: boolean;
  remembersFrom: number | null;
  /** Said over the box until the next message. */
  notice: string | null;
  /** The tool calls whose move this tab refused for unsaved changes. Only this tab knows: the Worker and Claude are not told, and nothing is stored. */
  refused: readonly string[];
}

/** What an act came to: `true` it took you somewhere, `false` it did not, `'unsaved'` it was not made because it would have lost typing. */
export type Performed = boolean | 'unsaved';

/**
 * What the screen does for the assistant: `perform` an act the Worker asked of
 * this tab and say what came of it, and `afterMoving`, called once the reply
 * that took you somewhere has ended.
 */
export interface Acting {
  perform: (act: AssistantAct) => Performed | Promise<Performed>;
  afterMoving: () => void;
}

const NOTHING: Shown = { standing: 'read', replies: [], earlier: false, remembersFrom: null, notice: null, refused: [] };

/** When the day's money starts anew after `at`, which is midnight UTC, on this device's clock. */
export function answersAgainFrom(at: string): string {
  const day = new Date(at);
  day.setUTCHours(24, 0, 0, 0);
  return timeOfDayLabel(day);
}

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
  /** Stop pressed and not yet answered: a message is sent after it, so the Worker never meets the new one while it still writes the old. */
  #stopping: Promise<unknown> = Promise.resolve();
  /** Each message's or Continue's request, until the Worker has taken it, which a Stop for it waits for. */
  readonly #posted = new Map<string, Promise<unknown>>();
  #catchingUp = false;
  /** Counts what this tab sent or deleted, so a read that began before it is known to be out of date. */
  #acted = 0;
  #deletingNow = false;
  readonly #signedOut: () => void;
  readonly #acting: Acting;
  /** The acts this tab has done, by the tool call that asked, so none is done twice. */
  readonly #done = new Set<string>();
  /** What the acts do is done one after another, in the order they came. */
  #acts: Promise<unknown> = Promise.resolve();
  /** An act took you somewhere, and the reply is not over. */
  #moved = false;

  constructor(signedOut: () => void = () => {}, acting: Acting = { perform: () => false, afterMoving: () => {} }) {
    this.#signedOut = signedOut;
    this.#acting = acting;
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

  /**
   * Reads the conversation again when the tab is next focused, and shows it only
   * if it differs from what is here, so what was scrolled to stays. A tab that is
   * following a reply is up to date. It finds a reply another tab began, one that
   * has ended since, and a conversation another tab deleted.
   */
  async catchUp(): Promise<void> {
    if (this.running() || this.#shown.standing !== 'read' || this.#catchingUp || this.#deletingNow) return;
    this.#catchingUp = true;
    const { signal } = this.#requests;
    const acted = this.#acted;
    try {
      const read = await readConversation();
      // What this tab sent or deleted since the read began is newer than the read.
      if (signal.aborted || this.running() || this.#acted !== acted || this.#deletingNow || this.#holdsAsItIs(read)) return;
      this.#hold(read, this.#begin().signal);
    } catch (error) {
      // Offline, or the Worker is away: what is on screen stays, and the next focus asks again.
      if (!signal.aborted) this.#ifSignedOut(error);
    } finally {
      this.#catchingUp = false;
    }
  }

  /** Whether `read` is what is on screen already, apart from the earlier replies scrolled up to and what never got there. */
  #holdsAsItIs(read: AssistantConversation): boolean {
    const here = this.#shown.replies.filter((reply) => reply.trouble !== 'unsent');
    if (this.#conversation !== null && read.conversation !== this.#conversation) return false;
    if (here.length < read.replies.length || (read.replies.length === 0 && here.length > 0)) return false;
    const tail = here.slice(here.length - read.replies.length);
    return read.replies.every((reply, at) => seenOf(reply) === seenOf(tail[at]!)) && this.#shown.replies.every((reply) => reply.trouble !== 'lost');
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

  /** Ends the reply that is running, drawn stopped at once with the words it has; the Worker is told after, and a message sent meanwhile waits for it. */
  stop(): void {
    const running = this.#shown.replies.findLast((reply) => reply.status === 'running');
    if (!running) return;
    this.#change(running.id, (was) => replyAfter(was, { type: 'settled', status: 'stopped', reason: null, settledAt: new Date().toISOString() }));
    this.#acted += 1;
    const stopping = (this.#posted.get(running.id) ?? Promise.resolve()).then(() => stopReply(running.id)).catch((error: unknown) => {
      this.#ifSignedOut(error);
      // It may still be writing, so what the Worker has is shown, and the person is told.
      return this.read().then(() => this.#show({ notice: 'Stop did not reach Cockpit, so the answer may still be written.' }));
    });
    // After any Stop still unanswered too, so a message waits for all of them.
    this.#stopping = Promise.all([this.#stopping, stopping]);
  }

  /**
   * Goes on from the last reply, interrupted or a failed continuation, in a new reply, drawn at once under
   * it. The new reply's id is worked out from the old one, so another tab that
   * pressed it too is followed, not answered twice.
   */
  async continue(from: ShownReply, where: AssistantWhere): Promise<void> {
    if (this.running() || from.trouble || (from.status !== 'interrupted' && !(from.status === 'failed' && isContinuation(from.id))) || this.#shown.replies.at(-1)?.id !== from.id) return;
    const reply: ShownReply = {
      id: continuationOf(from.id),
      position: from.position + 1,
      asked: '',
      parts: [],
      status: 'running',
      reason: null,
      startedAt: new Date().toISOString(),
      settledAt: null,
    };
    this.#acted += 1;
    this.#show({ replies: [...this.#shown.replies, reply], notice: null });
    const { signal } = this.#requests;
    const withdraw = () => this.#show({ replies: this.#shown.replies.filter((one) => one.id !== reply.id) });
    try {
      const going = continueReply(from.id, where, signal);
      this.#posted.set(reply.id, going.then(() => this.#posted.delete(reply.id), () => this.#posted.delete(reply.id)));
      const went = await going;
      if (typeof went === 'object') return void this.#take(reply.id, went.events, signal, true);
      withdraw();
      if (went === 'spent') this.#show({ notice: `The assistant is done for today. It answers again from ${answersAgainFrom(reply.startedAt)}.` });
      else {
        await this.read();
        if (went === 'busy') this.#show({ notice: 'Another answer is being written.' });
      }
    } catch (error) {
      if (signal.aborted) return;
      this.#ifSignedOut(error);
      withdraw();
      this.#show({ notice: "The assistant can't be reached. You can try again." });
    }
  }

  /**
   * Yes or No on the card a reply waits at, drawn at once: Yes as its changes
   * being made, No as none made. What the Worker says then is what stands, so a
   * card another tab answered first shows as that tab left it. **On a list of new
   * Items, Yes is Add**, with `items` the ones kept as they were left; a list
   * stopped halfway can be added again.
   */
  async answer(reply: ShownReply, yes: boolean, items?: readonly AssistantKeptItem[]): Promise<void> {
    if (this.running() || (reply.status !== 'waiting' && !holdsAskedItems(reply))) return;
    this.#acted += 1;
    this.#change(reply.id, (was) => (yes ? added(was, items) : declined(was)));
    const { signal } = this.#requests;
    try {
      const answering = answerCard(reply.id, yes, signal, items);
      // Stop pressed meanwhile waits for the Worker to take the Yes, or it would find nothing running and the changes would be made after.
      if (yes) this.#posted.set(reply.id, answering.then(() => this.#posted.delete(reply.id), () => this.#posted.delete(reply.id)));
      const events = await answering;
      if (events !== null && events !== BUSY && !('invalid' in events)) return void this.#take(reply.id, events, signal, true);
      await this.read();
      if (events === BUSY) this.#show({ notice: 'Another answer is being written.' });
      else if (events !== null && 'invalid' in events) this.#show({ notice: events.invalid });
    } catch (error) {
      if (signal.aborted) return;
      this.#ifSignedOut(error);
      await this.read();
      this.#show({ notice: 'Your answer did not reach Cockpit. You can answer again.' });
    }
  }

  /** Sends a message, or says it was not taken, so its text can go back in the box. A card left waiting is declined by it. */
  async send(text: string, where: AssistantWhere, files: readonly File[] = []): Promise<Sent> {
    if (this.running()) return 'busy';
    this.#show({ replies: this.#shown.replies.map((one) => (one.status === 'waiting' || holdsAskedItems(one) ? declined(one) : one)) });
    const reply: ShownReply = {
      id: uuidv7(),
      position: (this.#shown.replies.findLast((one) => one.trouble !== 'unsent')?.position ?? 0) + 1,
      asked: text,
      ...(files.length > 0 ? { attached: files } : {}),
      parts: [],
      status: 'running',
      reason: null,
      startedAt: new Date().toISOString(),
      settledAt: null,
    };
    this.#acted += 1;
    this.#show({ replies: [...this.#shown.replies, reply], notice: null });
    return this.#sendAgain(reply, where);
  }

  /** After trouble of this tab's own: the same message under the same id, so it is answered once, or the same reply looked up again. As `send`, it says whether the message was taken. */
  async again(reply: ShownReply, where: AssistantWhere): Promise<Sent> {
    if (reply.trouble === 'lost') {
      await this.read();
      return 'taken';
    }
    const { trouble: _over, ...sound } = reply;
    this.#acted += 1;
    this.#change(reply.id, () => ({ ...sound, status: 'running' }));
    return this.#sendAgain(sound, where);
  }

  async #sendAgain(reply: ShownReply, where: AssistantWhere): Promise<Sent> {
    // Taken before the wait, so another New conversation during it ends this message with the rest.
    const { signal } = this.#requests;
    await this.#deleting;
    await this.#stopping;
    try {
      signal.throwIfAborted();
      // Stop was pressed on it while it waited: the Worker is never told of it, and its words go back in the box.
      if (this.#shown.replies.find((one) => one.id === reply.id)?.status === 'stopped') {
        this.#show({ replies: this.#shown.replies.filter((one) => one.id !== reply.id) });
        return 'busy';
      }
      const posting = sendMessage({ replyId: reply.id, text: reply.asked, where }, reply.attached ?? [], signal);
      this.#posted.set(reply.id, posting.then(() => this.#posted.delete(reply.id), () => this.#posted.delete(reply.id)));
      const events = await posting;
      if (typeof events === 'object' && 'refused' in events) {
        this.#show({ replies: this.#shown.replies.filter((one) => one.id !== reply.id) });
        // A card or list this message declined on screen still waits on the Worker, as after busy.
        await this.read();
        this.#show({ notice: `${events.refused} Your message is still in the box.` });
        return events;
      }
      if (events !== BUSY) {
        void this.#take(reply.id, events, signal, true);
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
    this.#acted += 1;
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
    this.#deletingNow = true;
    const result = await deleting;
    if (this.#deleting === deleting) this.#deletingNow = false;
    // Another press since has an outcome of its own, and a closed column has nothing to say.
    if (result === 'deleted' || this.#deleting !== deleting || this.#requests.signal.aborted) return;
    // A message sent meanwhile reads the conversation again by itself, once it is found to stand elsewhere in it.
    const sending = this.#shown.replies.length > 0;
    if (!sending) await this.read();
    if (result === 'failed') this.#show({ notice: 'The conversation could not be deleted. Try New conversation again.' });
    else if (sending) return;
    else if (this.#shown.replies.length > 0) this.#show({ notice: 'This conversation was begun in another tab. Press New conversation again to delete it.' });
  }

  /** `acts`: this is the stream of the message or Continue this tab sent, the only one whose acts it does. A stream it follows or rejoins is another tab's or the same reply read again. */
  async #take(replyId: string, events: AsyncIterable<AssistantEvent>, signal: AbortSignal, acts = false): Promise<void> {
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
        // Stop pressed while the request was on its way: the reply is drawn stopped, and the Worker's word that it runs is not the end of it.
        const stoppedHere = event.type === 'reply' && event.reply.status === 'running' && this.#shown.replies.some((reply) => reply.id === replyId && reply.status === 'stopped');
        // The files this tab sent stay with it, so they are shown from here rather than fetched back.
        const kept = (was: ShownReply): ShownReply => ({ ...replyAfter(was, event), ...(was.attached ? { attached: was.attached } : {}) });
        this.#change(replyId, (was) => (stoppedHere ? { ...kept(was), status: 'stopped' } : kept(was)));
        // What was said about this answer being written no longer holds.
        if (event.type === 'settled') this.#show({ notice: null });
        if (event.type === 'act' && acts) this.#act(event.id, event.act);
        if (event.type === 'settled') void this.#acts.then(() => this.#endMoving());
        settled = this.#shown.replies.find((reply) => reply.id === replyId)?.status !== 'running';
      }
    } catch {
      // The connection went; the reply itself goes on, so it is followed again.
    }
    if (!settled && !signal.aborted) await this.#rejoin(replyId, signal);
  }

  /** Does what the Worker asked of this tab, once. Only the tab that sent the message is asked, so another tab or a reload never gets here. */
  #act(id: string, act: AssistantAct): void {
    if (this.#done.has(id)) return;
    this.#done.add(id);
    this.#acts = this.#acts.then(async () => {
      try {
        const came = await this.#acting.perform(act);
        if (came === 'unsaved') this.#show({ refused: [...this.#shown.refused, id] });
        else if (came) this.#moved = true;
      } catch {
        // A screen that could not do it stays as it was; the line in the chat still says what was asked.
      }
    });
  }

  #endMoving(): void {
    if (!this.#moved) return;
    this.#moved = false;
    this.#acting.afterMoving();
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

/** Whether a reply holds a list with Items still waiting for Add: one stopped halfway can be added again. */
export const holdsAskedItems = (reply: AssistantReply): boolean => reply.parts.some((part) => part.kind === 'list' && part.items.some((item) => item.state === 'asked'));

/** A reply whose card was answered No, or left for a new message: none of its changes is made. A list not added is declined the same way. */
function declined(reply: ShownReply): ShownReply {
  return {
    ...reply,
    status: reply.status === 'waiting' ? 'done' : reply.status,
    parts: reply.parts.map((part) =>
      part.kind === 'card'
        ? { ...part, answer: 'no', changes: part.changes.map((change) => (change.state === 'asked' ? { ...change, state: 'declined' } : change)) }
        : part.kind === 'list'
          ? { ...part, answer: 'no', items: part.items.map((item) => (item.state === 'asked' ? { ...item, state: 'declined' } : item)) }
          : part,
    ),
  };
}

/** A reply as it is drawn once Yes, or Add, was pressed: its card answered, and the Items of a list left out dropped from it. */
function added(reply: ShownReply, kept: readonly AssistantKeptItem[] | undefined): ShownReply {
  const keeps = new Set(kept?.map((item) => item.id));
  return {
    ...reply,
    status: 'running',
    parts: reply.parts.map((part) =>
      part.kind === 'card'
        ? { ...part, answer: 'yes' }
        : part.kind === 'list'
          ? {
              ...part,
              answer: 'yes',
              items: part.items.map((item) => {
                const edited = kept?.find((one) => one.id === item.id);
                if (item.state !== 'asked') return item;
                if (!keeps.has(item.id) || !edited) return { ...item, state: 'declined' };
                return { ...item, title: edited.title, state: 'making' };
              }),
            }
          : part,
    ),
  };
}

/** What a person sees of a reply, so the words a tab streamed and the same words read back, which are numbered differently, are the same. */
function seenOf(reply: AssistantReply): string {
  const { id, position, asked, status, reason, settledAt } = reply;
  const parts = reply.parts.map((part) => (part.kind === 'words' ? ['words', part.text] : part.kind === 'lookup' ? ['lookup', part.id, part.tool, part.state] : [part.kind, part]));
  return JSON.stringify([id, position, asked, status, reason, settledAt, parts]);
}
