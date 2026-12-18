import { DurableObject } from 'cloudflare:workers';
import {
  ASSISTANT_FILES_BYTES,
  replyAfter,
  type AssistantCardPart,
  type AssistantChangeState,
  type AssistantConversation,
  type AssistantEvent,
  type AssistantFailure,
  type AssistantKeptItem,
  type AssistantListPart,
  type AssistantReply,
  type AssistantReplyStatus,
  type AssistantWhere,
  continuationOf,
} from '@cockpit/shared/assistant';
import type { ChangeAsked, MessageSent, ReplyBegun } from '../accounts/assistant.js';
import { deleteConversationFiles, openAccount, readConversationFile, type Account } from '../accounts/index.js';
import { base64Of } from '../domain/attachments.js';
import { AssistantBrokeOff, type AssistantAi } from '../ai/assistant-ai.js';
import { assistantAiFor } from '../ai/index.js';
import type { SpokenMessage } from '../ai/prompts/assistant.v6.js';
import { asksFirst } from '../domain/assistant-changes.js';
import { ASSISTANT_DOLLARS_PER_DAY, LOOKUPS_PER_REPLY_CHARACTERS, MADE_ON_YES, filesToSend, fitted, withoutEarlierFiles, isListItem, listOf, listOwnerOf, shownReply, whereOf, type SaidPart } from '../domain/assistant.js';
import { addedOpening, listResult, type ListRow } from '../domain/assistant-list.js';
import type { Env } from '../env.js';
import { CREATE_ITEM } from '../mcp/create-item.js';
import { EARLIER_NOT_MADE, EARLIER_REFUSED, isLayout, layoutTitle, isStructureRead, readStructureFor, refusedAtYes, wordsOfCard } from './layout.js';
import { cockpitTools } from '../mcp/server.js';
import { REVIEW_NEW_ITEMS, addedWith, readProposal, type ProposalRead } from './new-items.js';
import {
  CHANGE_WHAT,
  DELETED_SINCE,
  THE_ASSISTANT,
  changeTools,
  isChange,
  makeChange,
  readChange,
  type ChangeMade,
  type ChangeRead,
  type ChangeShown,
  type CockpitTools,
} from './changes.js';
import type { ReplyRunnerRpc } from './rpc.js';
import { assistantTools, lookUp, type LookedUp } from './tools.js';

/** What Claude is told of a change asked for beside a list of new Items. */
const LIST_FIRST = 'Not made: the list of new Items for the user to review comes first. Ask again after it is answered.';

/** What Claude is offered to call. */
type AssistantTools = Awaited<ReturnType<typeof assistantTools>>;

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

  async send(accountName: string, message: MessageSent): Promise<{ busy: true } | { busy: false; stream: ReadableStream<Uint8Array> }> {
    return this.#inTurn(async () => {
      const held = this.#running;
      if (held) return held.reply.id === message.replyId ? { busy: false as const, stream: this.#listen(held) } : { busy: true as const };

      const account = await openAccount(this.env, accountName);
      const begun = await account.assistant.replyBegun(message);
      if (!begun.begun) return { busy: false as const, stream: justThis({ type: 'reply', reply: begun.reply, remembersFrom: begun.remembersFrom }) };

      return { busy: false as const, stream: this.#start(account, accountName, begun) };
    });
  }

  async knows(accountName: string, replyId: string): Promise<boolean> {
    return this.#inTurn(async () => this.#running?.reply.id === replyId || (await (await openAccount(this.env, accountName)).assistant.replyKnown(replyId)));
  }

  /** Begins running a reply that was just saved, and returns the stream of it. */
  #start(account: Account, accountName: string, begun: Extract<ReplyBegun, { begun: true }>): ReadableStream<Uint8Array> {
    return this.#begin(shownReply(begun.reply, begun.said), begun.remembersFrom, (running) => this.#run(account, accountName, running, (ai) => this.#answer(ai, account, accountName, running, begun.said)));
  }

  #begin(reply: AssistantReply, remembersFrom: number | null, run: (running: Running) => Promise<void>): ReadableStream<Uint8Array> {
    const running: Running = { reply, remembersFrom, listeners: new Set(), acting: new Set(), abort: new AbortController(), finished: Promise.resolve() };
    this.#running = running;
    // The tab that sent the message is the one that does what the answer asks of it.
    const stream = this.#listen(running, true);
    running.finished = run(running);
    this.ctx.waitUntil(running.finished);
    return stream;
  }

  async answerCard(
    accountName: string,
    replyId: string,
    yes: boolean,
    items?: readonly AssistantKeptItem[],
  ): Promise<{ refused: 'none' | 'busy'; why?: undefined; stream?: undefined } | { refused: 'invalid'; why: string; stream?: undefined } | { refused?: undefined; why?: undefined; stream: ReadableStream<Uint8Array> }> {
    return this.#inTurn(async () => {
      const held = this.#running;
      // Yes pressed again while its changes are made, in this tab or another: it follows them, and makes none twice.
      if (held) return held.reply.id === replyId ? { stream: this.#listen(held) } : { refused: 'busy' as const };
      const account = await openAccount(this.env, accountName);
      const answered = await account.assistant.cardAnswered(replyId, yes, items);
      if (answered.outcome === 'none') return { refused: 'none' as const };
      if (answered.outcome === 'invalid') return { refused: 'invalid' as const, why: answered.why };
      if (answered.outcome === 'answered') return { stream: justThis({ type: 'reply', reply: answered.reply, remembersFrom: answered.remembersFrom }) };
      const { reply, said, changes } = answered;
      return {
        stream: this.#begin(shownReply(reply, said, answered.all), answered.remembersFrom, (running) =>
          this.#run(account, accountName, running, (ai) =>
            changes.some(isListItem) ? this.#addList(ai, account, accountName, running, said, changes, answered.all) : this.#makeCard(ai, account, accountName, running, said, changes),
          ),
        ),
      };
    });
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
      // Its files first, then its rows (issue 2411): stopped in between, the conversation is still there without its files, and pressing again finishes it.
      const files = await account.assistant.conversationFiles(conversation);
      if (files === null) return 'nothing';
      await deleteConversationFiles(this.env, accountName, files);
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

  /** Runs one reply to its end: done, or waiting at a card. Never rejects: whatever goes wrong is the reply's own ending. */
  async #run(account: Account, accountName: string, running: Running, work: (ai: AssistantAi) => Promise<'done' | 'waiting'>): Promise<void> {
    let status: AssistantReplyStatus = 'done';
    let reason: AssistantFailure | null = null;
    try {
      await this.ctx.storage.setAlarm(Date.now() + STAY_AWAKE_MS);
      const ai = assistantAiFor(this.env);
      if (!ai) throw new EndedShort('no-key');
      status = await work(ai);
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

  /** What saves a message of the running reply: one whose conversation was deleted meanwhile stops it. */
  #saver(account: Account, running: Running) {
    const { signal } = running.abort;
    return async (role: 'assistant' | 'tools', content: SaidPart[]) => {
      if (content.length > 0 && (await account.assistant.said(running.reply.id, [{ role, content }])) === 'gone') {
        running.abort.abort();
        signal.throwIfAborted();
      }
    };
  }

  /** The tools that change Items, as `/mcp` has them, called here for the assistant. */
  #cockpit(account: Account, accountName: string): CockpitTools {
    return cockpitTools(this.env, { waitUntil: (promise) => this.ctx.waitUntil(promise) }, account, accountName, THE_ASSISTANT);
  }

  /**
   * Makes one change the reply asked for and tells the tabs as it goes: saved as
   * begun before it is made, so a deploy between the two leaves it marked as one
   * that may have been made, and saved again with how it went.
   */
  async #make(account: Account, cockpit: CockpitTools, running: Running, change: { id: string; name: string; input: unknown; read: Extract<ChangeRead, { ok: true }> }, card: boolean): Promise<ChangeMade> {
    const replyId = running.reply.id;
    // Stopped while it was read: it is not begun.
    running.abort.signal.throwIfAborted();
    const begun = { toolUseId: change.id, status: 'started' as const, card, shown: change.read.shown };
    const saved = card ? await account.assistant.changeSettled(replyId, begun) : await account.assistant.changesSaved(replyId, [{ ...begun, tool: change.name, input: change.input }]);
    // Its conversation was deleted meanwhile: nothing is made that could not be saved first.
    if (saved === 'gone') {
      running.abort.abort();
      running.abort.signal.throwIfAborted();
    }
    this.#showChange(running, change.id, change.read.shown, 'making', card);
    const made = await makeChange(cockpit, account, change.name, change.input, change.read);
    await account.assistant.changeSettled(replyId, { toolUseId: change.id, status: made.status, card, shown: made.shown });
    this.#showChange(running, change.id, made.shown, made.status, card);
    return made;
  }

  /** The changes a card held, saved as not made where its reply ended before it could wait for Yes. */
  async #declineHeld(account: Account, running: Running, reads: ReadonlyMap<string, ChangeRead>): Promise<void> {
    for (const [toolUseId, read] of reads) {
      if (read.ok) await account.assistant.changeSettled(running.reply.id, { toolUseId, status: 'declined', card: true, shown: read.shown });
    }
  }

  /** The Items of a list that its reply ended before it could wait for Add: not added, as the card's changes are not made. */
  async #declineList(account: Account, running: Running, items: readonly ChangeAsked[]): Promise<void> {
    for (const { toolUseId, shown } of items) await account.assistant.changeSettled(running.reply.id, { toolUseId, status: 'declined', card: true, shown });
  }

  /** A change as the tabs show it: its own line, or a line of the card. */
  #showChange(running: Running, id: string, shown: ChangeShown, state: AssistantChangeState, card: boolean): void {
    const change = { id, ...shown, state };
    // An Item of a list of proposed Items is drawn on its list.
    const listed = running.reply.parts.find((part): part is AssistantListPart => part.kind === 'list' && part.items.some((one) => one.id === id));
    if (listed) {
      this.#tell(running, { type: 'part', part: { ...listed, answer: 'yes', items: listed.items.map((one) => (one.id === id ? change : one)) } });
      return;
    }
    if (!card) {
      this.#tell(running, { type: 'part', part: { kind: 'change', ...change } });
      return;
    }
    const drawn = running.reply.parts.find((part): part is AssistantCardPart => part.kind === 'card');
    if (drawn) this.#tell(running, { type: 'part', part: { ...drawn, changes: drawn.changes.map((one) => (one.id === id ? change : one)) } });
  }

  /**
   * Yes on a card: **exactly the changes saved on it are made**, in order, each
   * with its own outcome, and Claude is not asked again what they were. One on an
   * Item deleted since is skipped and named. Then one call to Claude, offered no
   * tool, says what happened.
   */
  async #makeCard(ai: AssistantAi, account: Account, accountName: string, running: Running, said: SpokenMessage[], changes: readonly ChangeAsked[]): Promise<'done' | 'waiting'> {
    const { signal } = running.abort;
    const cockpit = this.#cockpit(account, accountName);
    const tools = await assistantTools(account, await changeTools(cockpit));
    const results: SaidPart[] = [];
    /** A list to the layout that was refused: the ones after it on the card may follow it, so they are not made. */
    let layoutRefused = false;
    /** Whether a list to the layout came before on the card, so the next was checked only at Yes (as `#answer` read them). */
    let early = false;
    try {
      for (const change of changes) {
        signal.throwIfAborted();
        const tool = tools.find((one) => one.name === change.tool);
        const layout = isLayout(change.tool);
        // Read against Cockpit as it is now, which the lists before it have made: `early` only decides how a refusal is told.
        const reread: ChangeRead = layoutRefused && layout ? { ok: false, refusal: EARLIER_NOT_MADE } : await readChange(account, tool, change.tool, change.input);
        // A list to the layout keeps the words the card showed, which were written for the whole card.
        const read: ChangeRead = reread.ok && layout ? { ...reread, shown: change.shown } : reread;
        let made: ChangeMade;
        if (read.ok && !(read.before?.dismissed && read.asked.kind !== 'restore')) {
          made = await this.#make(account, cockpit, running, { id: change.toolUseId, name: change.tool, input: change.input, read }, true);
        } else {
          // Not made: it could not be read again, or its Item was deleted after the card was shown.
          made = read.ok
            ? { status: 'refused', shown: { ...change.shown, fields: [], why: DELETED_SINCE }, told: 'This Item was deleted after the card was shown, so it was left as it is.' }
            : { status: 'refused', shown: { ...change.shown, fields: [], why: layout && read.refusal !== EARLIER_NOT_MADE ? refusedAtYes(early, read.refusal) : (read.why ?? read.refusal) }, told: read.refusal };
          await account.assistant.changeSettled(running.reply.id, { toolUseId: change.toolUseId, status: made.status, card: true, shown: made.shown });
          this.#showChange(running, change.toolUseId, made.shown, made.status, true);
        }
        if (layout) {
          early = true;
          if (made.status === 'refused') layoutRefused = true;
        }
        results.push({ type: 'tool_result', toolUseId: change.toolUseId, text: `${MADE_ON_YES} ${made.told}`, failed: made.status === 'refused' });
      }
    } catch (error) {
      // Stopped or broken between two changes: Claude is told how each one made went, and the rest are answered as cut off.
      await this.#saver(account, running)('tools', results).catch(() => {});
      throw error;
    }
    return this.#reportOn(ai, account, accountName, running, said, results, tools);
  }

  /**
   * Saves what Claude is told of what the user answered, and lets it say what happened in one call that may not look anything up.
   * **`tools` are the ones it was offered before the changes were made**: a Workspace made on Yes changes what the tools list names, and its reasoning, sent back, is bound to the list it was made with.
   */
  async #reportOn(ai: AssistantAi, account: Account, accountName: string, running: Running, said: SpokenMessage[], results: SaidPart[], tools?: AssistantTools): Promise<'done' | 'waiting'> {
    await this.#saver(account, running)('tools', results);
    // Only this reply's own message goes back as sent: thinking is left out of the replies before.
    const asSent = said.map((message): SpokenMessage => {
      const sent = message.replyPosition === running.reply.position ? message.content.find((part) => part.type === 'sent') : undefined;
      return sent?.type === 'sent' ? { ...message, asSent: sent.blocks } : message;
    });
    return this.#answer(ai, account, accountName, running, [...asSent, { replyPosition: running.reply.position, role: 'tools', content: results }], CALLS_PER_REPLY, tools);
  }

  /**
   * Add on a list of proposed Items: **the Worker adds each Item kept, as the
   * person left it, through `create_item`**, and Claude is not asked to. Each
   * has its own outcome, saved before it is made and after, so Add pressed again
   * after a stop adds only the Items still waiting. One call to Claude, offered
   * no tool, then says what happened. Stopped or broken partway, nothing is told
   * to Claude yet: the Items still waiting can be added, or declined by the next message.
   */
  async #addList(ai: AssistantAi, account: Account, accountName: string, running: Running, said: SpokenMessage[], changes: readonly ChangeAsked[], all: readonly ChangeAsked[]): Promise<'done' | 'waiting'> {
    const cockpit = this.#cockpit(account, accountName);
    const made = new Map<string, ListRow>();
    // `create_item` files an Item on top of its Panel, so the ones bound for a Panel are added last to first among themselves and read in the list's order there; the others stay where they are.
    const listed = changes.filter(isListItem);
    const forPanels = listed.filter((change) => change.shown.proposal!.panelId !== null).reverse();
    const inOrderAdded = listed.map((change) => (change.shown.proposal!.panelId === null ? change : forPanels.shift()!));
    for (const change of inOrderAdded) {
      running.abort.signal.throwIfAborted();
      // Read again for each Item, so a Panel deleted while the list is added goes to the Inbox, and says so.
      const added = addedWith(change.shown.title, change.shown.proposal!, await account.panelCatalogue());
      if (!added.ok) {
        const shown = { ...change.shown, why: added.refusal };
        await account.assistant.changeSettled(running.reply.id, { toolUseId: change.toolUseId, status: 'refused', card: true, shown });
        this.#showChange(running, change.toolUseId, shown, 'refused', true);
        made.set(change.toolUseId, { status: 'refused', shown });
        continue;
      }
      const read = { ok: true as const, asked: { kind: 'add' as const }, shown: { ...change.shown, why: added.note }, before: null };
      const one = await this.#make(account, cockpit, running, { id: change.toolUseId, name: CREATE_ITEM, input: added.args, read }, true);
      made.set(change.toolUseId, { status: one.status, shown: one.shown });
    }
    const rows: ListRow[] = all.filter(isListItem).map((change) => made.get(change.toolUseId) ?? { status: change.status, shown: change.shown });
    const owner = listOwnerOf(changes.find(isListItem)!.toolUseId)!;
    return this.#reportOn(ai, account, accountName, running, said, [{ type: 'tool_result', toolUseId: owner, text: listResult(rows, addedOpening(rows)), failed: false }]);
  }

  /**
   * What Claude is sent, with the bytes of the files it reads put on them
   * (issue 2411): **only those of the messages it remembers**, so an older one is
   * still shown in the chat and not sent. One the bucket no longer holds, or past
   * what one call carries (`filesToSend`), is told to Claude by name instead.
   * Read once a reply, and kept in memory only.
   */
  async #withFiles(accountName: string, said: SpokenMessage[]): Promise<SpokenMessage[]> {
    const sent = filesToSend(said);
    const read: SpokenMessage[] = [];
    for (const [at, message] of said.entries()) {
      if (message.role !== 'person' || !message.content.some((part) => part.type === 'file')) {
        read.push(message);
        continue;
      }
      let nth = 0;
      const content: SaidPart[] = [];
      for (const [n, part] of message.content.entries()) {
        if (part.type !== 'file') {
          content.push(part);
          continue;
        }
        const where = { accountName, replyId: message.replyId ?? '', n: nth };
        nth += 1;
        if (!sent.has(`${at}:${n}`)) {
          content.push({ ...part, unsent: 'too-large' });
          continue;
        }
        const bytes = message.replyId ? await readConversationFile(this.env, where, ASSISTANT_FILES_BYTES) : null;
        content.push(bytes ? { ...part, data: base64Of(bytes) } : { ...part, unsent: 'gone' });
      }
      read.push({ ...message, content });
    }
    return read;
  }

  /** Asks Claude, looks up what it asks for and asks again, until it has answered or a card waits. Each message is saved as it ends. */
  async #answer(ai: AssistantAi, account: Account, accountName: string, running: Running, said: SpokenMessage[], firstCall = 1, offered?: AssistantTools): Promise<'done' | 'waiting'> {
    const { signal } = running.abort;
    const { position: replyPosition } = running.reply;
    const cockpit = this.#cockpit(account, accountName);
    const tools = offered ?? (await assistantTools(account, await changeTools(cockpit)));
    const where = whereOf(said, replyPosition);
    said = await this.#withFiles(accountName, said);
    const save = this.#saver(account, running);
    /** The Items this reply added or changed, of which the sixth asks first. */
    const touched = new Set<string>();

    let left = LOOKUPS_PER_REPLY_CHARACTERS;
    for (let call = firstCall; call <= CALLS_PER_REPLY; call += 1) {
      signal.throwIfAborted();
      const last = call === CALLS_PER_REPLY;
      // What the call reads is priced before it is made, so a large file is not sent past the day's dollar.
      // A call no day could pay for, a PDF of a hundred pages say, is told apart from a day that is done.
      const needs = ai.inputDollars({ said, tools, last });
      if (needs > ASSISTANT_DOLLARS_PER_DAY) throw new EndedShort('too-long-to-read');
      if (!(await account.assistant.moneyLeft(new Date().toISOString(), needs))) throw new EndedShort('spent');
      signal.throwIfAborted();

      const heard = new Map<number, string>();
      const ask = () =>
        ai.answer({
          accountName,
          said,
          tools,
          last,
          signal,
          heard: (block, text) => {
            heard.set(block, (heard.get(block) ?? '') + text);
            // The call after Yes is named apart, since the card's reply already holds parts numbered as these are.
            this.#tell(running, { type: 'words', part: `${firstCall === CALLS_PER_REPLY ? 'yes' : call}-${block}`, text });
          },
          cost: (dollars) => account.assistant.spent(new Date().toISOString(), dollars),
        });
      const answer = await ask()
        .catch(async (error: unknown) => {
          // A file of an earlier message Claude will not take would fail every call that remembers it: asked once more without them, only this message's own fail.
          const withoutEarlier = withoutEarlierFiles(said);
          if (!(error instanceof AssistantBrokeOff && error.reason === 'error') || heard.size > 0 || withoutEarlier === said) throw error;
          said = withoutEarlier;
          return ask();
        })
        .catch(async (error: unknown) => {
          // The words that came are on the screen already, so they are kept.
          await save('assistant', [...heard.values()].filter((text) => text.trim() !== '').map((text) => ({ type: 'text', text })));
          throw error;
        });

      const ends = { 'too-long': 'too-long', declined: 'declined' } as const;
      // The last call was offered no tool, so a call it asks for anyway, as after Yes on a card, is never made.
      const lookups = answer.ended === 'lookups' && call < CALLS_PER_REPLY ? answer.content.filter((part) => part.type === 'tool_use') : [];
      if (answer.ended === 'too-long' || answer.ended === 'declined') {
        await save('assistant', answer.content.filter((part) => part.type === 'text'));
        throw new EndedShort(ends[answer.ended]);
      }
      if (lookups.length === 0) {
        await save('assistant', answer.content.filter((part) => part.type === 'text'));
        return 'done';
      }

      // A list of new Items is read against the account as it is now. Only the first that can be held waits: it is the one asking.
      const proposals = new Map<string, ProposalRead>();
      let list: string | null = null;
      try {
        const catalogue = lookups.some(({ name }) => name === REVIEW_NEW_ITEMS) ? await account.panelCatalogue() : [];
        for (const { id, name, input } of lookups) {
          if (name !== REVIEW_NEW_ITEMS) continue;
          const proposal = readProposal(id, input, catalogue, where?.workspace ?? null);
          proposals.set(id, proposal);
          if (proposal.ok && list === null) list = id;
        }
      } catch (error) {
        await save('assistant', answer.content.filter((part) => part.type === 'text'));
        throw error;
      }
      // Every change asked for is read before any is made, so the ones asked together wait on one card together. None is, beside a list: that asks first.
      const reads = new Map<string, ChangeRead>();
      try {
        // A list to the layout after another may name what that one makes or renames, so Cockpit checks it as Yes is pressed.
        // Once one is refused, the ones after it are too: one written to follow it would go into what is there instead.
        let early = false;
        let layoutRefused = false;
        for (const { id, name, input } of lookups) {
          if (!isChange(name) || list !== null) continue;
          const read: ChangeRead = isLayout(name) && layoutRefused ? { ok: false, refusal: EARLIER_REFUSED } : await readChange(account, tools.find((tool) => tool.name === name), name, input, early);
          reads.set(id, read);
          if (isLayout(name)) {
            early = true;
            if (!read.ok) layoutRefused = true;
          }
        }
        // The lists of one card are put in the words of the whole card: what a new Workspace or Dashboard ends up holding.
        const layout = lookups.flatMap(({ id, name, input }) => {
          const read = reads.get(id);
          return read?.ok && isLayout(name) ? [{ id, name, input, read, lines: read.shown.lines ?? [] }] : [];
        });
        const worded = wordsOfCard(layout);
        for (const [at, { id, read }] of layout.entries()) reads.set(id, { ...read, shown: { ...read.shown, lines: worded[at]! } });
      } catch (error) {
        // The words that came are on the screen already, so they are kept.
        await save('assistant', answer.content.filter((part) => part.type === 'text'));
        throw error;
      }
      const asked = [...reads.values()].flatMap((read) => (read.ok ? [read.asked] : []));
      const card = asked.length > 0 && asksFirst(asked, touched);
      // What the model sent is kept with a card, so it goes back to it, thinking and all, once the card is answered.
      await save('assistant', card || list !== null ? [...answer.content, { type: 'sent', blocks: [...answer.asSent] }] : answer.content);
      if (list !== null) {
        const held = proposals.get(list);
        if (held?.ok && (await account.assistant.changesSaved(running.reply.id, held.items)) === 'gone') {
          running.abort.abort();
          signal.throwIfAborted();
        }
      }
      if (card) {
        const held: ChangeAsked[] = lookups.flatMap(({ id, name, input }) => {
          const read = reads.get(id);
          return read?.ok ? [{ toolUseId: id, status: 'waiting' as const, card: true, shown: read.shown, tool: name, input }] : [];
        });
        if ((await account.assistant.changesSaved(running.reply.id, held)) === 'gone') {
          running.abort.abort();
          signal.throwIfAborted();
        }
      }

      const results: SaidPart[] = [];
      /** The Items a change of this message has gone to already, read again before the next change to them. */
      const madeOn = new Set<string>();
      try {
        for (const { id, name, input } of lookups) {
          // Stopped between two lookups: no more are made, and the ones asked for stay unanswered, which what Claude is next sent says.
          signal.throwIfAborted();
          const proposal = proposals.get(id);
          if (proposal) {
            if (proposal.ok && id === list) {
              this.#tell(running, { type: 'part', part: listOf({ status: 'waiting' }, id, proposal.items) });
            } else {
              const why = proposal.ok ? 'Only one list can wait at a time. Propose this one after the user answers the first.' : proposal.refusal;
              this.#tell(running, { type: 'part', part: { kind: 'lookup', id, tool: name, state: 'failed' } });
              results.push({ type: 'tool_result', toolUseId: id, text: why, failed: true });
            }
            continue;
          }
          if (list !== null && isChange(name)) {
            // Not made: the list asks first, and a card in the same answer would be a second question.
            const shown: ChangeShown = { what: CHANGE_WHAT[name] ?? 'change', itemId: null, workspaceId: null, title: isLayout(name) ? layoutTitle(name) : '', fields: [], why: LIST_FIRST };
            await account.assistant.changesSaved(running.reply.id, [{ toolUseId: id, status: 'refused', card: false, shown, tool: name, input }]);
            this.#showChange(running, id, shown, 'refused', false);
            results.push({ type: 'tool_result', toolUseId: id, text: LIST_FIRST, failed: true });
            continue;
          }
          const read = reads.get(id);
          if (read && !read.ok) {
            // Refused before anything was made: it says why, and is not listed as made.
            const shown: ChangeShown = { what: CHANGE_WHAT[name] ?? 'change', itemId: null, workspaceId: null, title: isLayout(name) ? layoutTitle(name) : '', fields: [], why: read.why ?? read.refusal };
            await account.assistant.changesSaved(running.reply.id, [{ toolUseId: id, status: 'refused', card: false, shown, tool: name, input }]);
            this.#showChange(running, id, shown, 'refused', false);
            results.push({ type: 'tool_result', toolUseId: id, text: read.refusal, failed: true });
            continue;
          }
          if (read && card) {
            if (!running.reply.parts.some((part) => part.kind === 'card')) {
              const drawn = lookups.flatMap((one) => {
                const held = reads.get(one.id);
                return held?.ok ? [{ id: one.id, ...held.shown, state: 'asked' as const }] : [];
              });
              this.#tell(running, { type: 'part', part: { kind: 'card', id: running.reply.id, answer: 'waiting', changes: drawn } });
            }
            continue;
          }
          if (read) {
            // A second change to an Item in one message lists what it moved, not what the first did.
            const again = read.shown.itemId && madeOn.has(read.shown.itemId) ? await readChange(account, tools.find((tool) => tool.name === name), name, input) : read;
            // One that cannot be read again is not measured against the Item as it was before the first.
            const made = await this.#make(account, cockpit, running, { id, name, input, read: again.ok ? again : { ...read, before: null } }, false);
            // Counted whatever its outcome: a change refused partway, or an Item added without its file, was written.
            if (made.shown.itemId) {
              touched.add(made.shown.itemId);
              madeOn.add(made.shown.itemId);
            }
            results.push({ type: 'tool_result', toolUseId: id, text: made.told, failed: made.status === 'refused' });
            continue;
          }
          this.#tell(running, { type: 'part', part: { kind: 'lookup', id, tool: name, state: 'running' } });
          const looked: LookedUp = isStructureRead(name) ? await readStructureFor(cockpit, name, input) : await lookUp(account, this.env.APP_ORIGIN, name, input, new Date(), where);
          const found = fitted(looked, left);
          left -= found.text.length;
          const shows = found.failed ? undefined : found.shows;
          const act = found.failed ? undefined : found.act;
          this.#tell(running, { type: 'part', part: shows ? { ...shows, id } : { kind: 'lookup', id, tool: name, state: found.failed ? 'failed' : 'done' } });
          // Not kept in the reply and not sent to a tab that only follows: it is done once, by the tab that asked.
          if (act) this.#tellActing(running, { type: 'act', id, act });
          results.push({ type: 'tool_result', toolUseId: id, text: found.text, failed: found.failed, ...(shows ? { shows } : {}) });
        }
        await save('tools', results);
      } catch (error) {
        // Stopped or broken before the reply could wait at its card: nobody answered it, so none of it is made.
        if (card) await this.#declineHeld(account, running, reads).catch(() => {});
        const held = list === null ? undefined : proposals.get(list);
        if (held?.ok) await this.#declineList(account, running, held.items).catch(() => {});
        throw error;
      }
      // The reply ends at its card or its list; Yes or No, or Add, goes on with it.
      if (card || list !== null) return 'waiting';
      said = [
        ...said,
        { replyPosition, role: 'assistant', content: answer.content, asSent: answer.asSent },
        { replyPosition, role: 'tools', content: results },
      ];
    }
    return 'done';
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
