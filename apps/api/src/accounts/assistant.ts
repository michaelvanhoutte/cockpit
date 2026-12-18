import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { ASSISTANT_REPLIES_PAGE, continuationOf, isContinuation, type AssistantFailure, type AssistantFile, type AssistantKeptItem, type AssistantReply, type AssistantReplyStatus, type AssistantWhere } from '@cockpit/shared/assistant';
import { readKept, listResult, type ListedItem } from '../domain/assistant-list.js';
import {
  MESSAGES_PER_REPLY,
  NOT_ADDED,
  NOT_ADDED_REST,
  NOT_MADE,
  isListItem,
  listOwnerOf,
  memoryIn,
  rememberedFor,
  shownReply,
  within,
  type ChangeStatus,
  type SaidMessage,
  type SaidPart,
  type SavedChange,
  type SavedReply,
} from '../domain/assistant.js';
import type { AccountDb } from './client.js';
import { assistantChanges, assistantMessages, assistantReplies } from './schema.js';

/**
 * The assistant's conversation in the account's store ("Assistant: Claude's own
 * app can't see where you are in Cockpit: ask from a chat beside the Dashboard
 * and get an answer about your Items", issue 2406). The reply runner
 * (`assistant/reply-runner.ts`) is the only caller: it alone knows which reply
 * is still being written.
 *
 * **A conversation is named by the id of its first reply**, which is how a
 * *New conversation* pressed twice, or in a tab left open, cannot delete one
 * begun since.
 */

/** One page of the conversation as the chat opens it. */
export interface ConversationRead {
  conversation: string | null;
  replies: AssistantReply[];
  earlier: boolean;
  remembersFrom: number | null;
}

/** What a message sent becomes. */
export type ReplyBegun =
  /** Saved, with what Claude is sent for it: the remembered conversation, the new message last. */
  | { begun: true; reply: SavedReply; said: SaidMessage[]; remembersFrom: number | null }
  /** The message was sent before: its reply as it stands. */
  | { begun: false; reply: AssistantReply; remembersFrom: number | null };

/** What *Continue* becomes: as a message, or nothing begun because the day's money is spent or the reply is not the interrupted last one. */
export type ContinueBegun = ReplyBegun | { begun: false; reply: null; why: 'spent' | 'cannot' };

/** The store, or a transaction in it. */
type Db = Pick<AccountDb, 'select' | 'insert' | 'update'>;

const replyColumns = {
  id: assistantReplies.id,
  position: assistantReplies.position,
  status: assistantReplies.status,
  reason: assistantReplies.reason,
  startedAt: assistantReplies.startedAt,
  settledAt: assistantReplies.settledAt,
};

const ofAccount = (accountName: string) => eq(assistantReplies.tenantId, accountName);

/**
 * The last `ASSISTANT_REPLIES_PAGE` replies, or those before one. The replies
 * are found through the index on position, and their messages are one range of
 * theirs, so a long conversation costs what a short one does.
 *
 * **A reply saved as running that is not the one `held` was cut off**, by a
 * deploy or a crash: it is marked interrupted here, so the chat is never stuck.
 */
export function readConversation(db: AccountDb, accountName: string, before: number | null, held: string | null, at: string): ConversationRead {
  interruptAllBut(db, accountName, held, at);
  const newest = repliesBefore(db, accountName, before).all();
  const rows = newest.slice(0, ASSISTANT_REPLIES_PAGE).toReversed();
  const first = rows[0];
  if (!first) return { conversation: null, replies: [], earlier: false, remembersFrom: null };
  const said = saidBetween(db, accountName, first.position, rows.at(-1)!.position);
  const changes = changesOf(db, accountName, rows.map((row) => row.id));
  const earlier = newest.length > rows.length;
  return {
    conversation: earlier ? firstReply(db, accountName)!.id : first.id,
    replies: rows.map((row) => shownReply(row, said, changes.get(row.id))),
    earlier,
    remembersFrom: before === null ? startOf(db, accountName, rows.at(-1)!.position) : null,
  };
}

/** The query `readConversation` reads a page with, one reply over so a next page is known of. Exported for the test of its plan. */
export function repliesBefore(db: Db, accountName: string, before: number | null) {
  return db
    .select(replyColumns)
    .from(assistantReplies)
    .where(and(ofAccount(accountName), before === null ? undefined : lt(assistantReplies.position, before)))
    .orderBy(desc(assistantReplies.position))
    .limit(ASSISTANT_REPLIES_PAGE + 1);
}

/** The query the messages of the replies from one position to another are read with. Exported for the test of its plan. */
export function messagesBetween(db: Db, accountName: string, from: number, to: number) {
  return db
    .select({ replyId: assistantMessages.replyId, position: assistantMessages.position, role: assistantMessages.role, content: assistantMessages.content })
    .from(assistantMessages)
    .where(
      and(
        eq(assistantMessages.tenantId, accountName),
        gte(assistantMessages.position, from * MESSAGES_PER_REPLY),
        lt(assistantMessages.position, (to + 1) * MESSAGES_PER_REPLY),
      ),
    )
    .orderBy(asc(assistantMessages.position));
}

function saidBetween(db: Db, accountName: string, from: number, to: number): SaidMessage[] {
  return messagesBetween(db, accountName, from, to)
    .all()
    .map(({ replyId, position, role, content }) => ({
      replyPosition: Math.floor(position / MESSAGES_PER_REPLY),
      replyId,
      role,
      content: JSON.parse(content) as SaidMessage['content'],
    }));
}

/** The changes of some replies, by reply, each reply's in the order they were asked for: one range of the index on reply. Exported for the test of its plan. */
export function changesFor(db: Db, accountName: string, replyIds: readonly string[]) {
  return db
    .select({ id: assistantChanges.id, replyId: assistantChanges.replyId, tool: assistantChanges.tool, arguments: assistantChanges.arguments, shown: assistantChanges.shown, status: assistantChanges.status })
    .from(assistantChanges)
    .where(and(eq(assistantChanges.tenantId, accountName), inArray(assistantChanges.replyId, [...replyIds])))
    .orderBy(sql`rowid`);
}

/** A saved change, with what was asked for: the tool and its arguments. */
export interface ChangeAsked extends SavedChange {
  tool: string;
  input: unknown;
}

function changesOf(db: Db, accountName: string, replyIds: readonly string[]): Map<string, ChangeAsked[]> {
  const byReply = new Map<string, ChangeAsked[]>();
  if (replyIds.length === 0) return byReply;
  for (const row of changesFor(db, accountName, replyIds).all()) {
    const { card, ...shown } = JSON.parse(row.shown) as SavedChange['shown'] & { card: boolean };
    const change: ChangeAsked = {
      toolUseId: row.id.slice(row.replyId.length + 1),
      status: row.status as ChangeStatus,
      card,
      shown,
      tool: row.tool,
      input: JSON.parse(row.arguments) as unknown,
    };
    byReply.set(row.replyId, [...(byReply.get(row.replyId) ?? []), change]);
  }
  return byReply;
}

/** A change's row id: its tool call's, within its reply, so saving it again writes nothing twice. */
const changeId = (replyId: string, toolUseId: string) => `${replyId}:${toolUseId}`;

/**
 * Saves changes before any is made: `started` for one about to be made,
 * `waiting` for one a card holds. `gone` where the reply is no longer running,
 * which saves nothing.
 */
export function saveChanges(db: AccountDb, accountName: string, replyId: string, changes: readonly ChangeAsked[], at: string): 'added' | 'gone' {
  return db.transaction((tx) => {
    const reply = tx.select(replyColumns).from(assistantReplies).where(and(ofAccount(accountName), eq(assistantReplies.id, replyId))).get();
    if (reply?.status !== 'running') return 'gone' as const;
    for (const change of changes) {
      tx.insert(assistantChanges)
        .values({
          id: changeId(replyId, change.toolUseId),
          tenantId: accountName,
          replyId,
          tool: change.tool,
          arguments: JSON.stringify(change.input ?? null),
          shown: JSON.stringify({ card: change.card, ...change.shown }),
          status: change.status,
          createdAt: at,
          settledAt: change.status === 'waiting' || change.status === 'started' ? null : at,
        })
        .onConflictDoNothing()
        .run();
    }
    return 'added' as const;
  });
}

/** A change begun, made or refused, with what the chat now says of it. `gone` where its row is not there, its conversation deleted. */
export function settleChange(db: Db, accountName: string, replyId: string, change: SavedChange, at: string): 'settled' | 'gone' {
  const there = db
    .select({ id: assistantChanges.id })
    .from(assistantChanges)
    .where(and(eq(assistantChanges.tenantId, accountName), eq(assistantChanges.id, changeId(replyId, change.toolUseId))))
    .get();
  if (!there) return 'gone';
  db.update(assistantChanges)
    .set({ status: change.status, shown: JSON.stringify({ card: change.card, ...change.shown }), settledAt: change.status === 'started' ? null : at })
    .where(and(eq(assistantChanges.tenantId, accountName), eq(assistantChanges.id, changeId(replyId, change.toolUseId))))
    .run();
  return 'settled';
}

/**
 * Declines the card or the list a reply ends at: each change it holds is not
 * made, Claude is told why in the answers to its calls, and a waiting reply is
 * done. A reply stopped halfway through adding a list is left as it is.
 */
function declineCard(db: Db, accountName: string, reply: SavedReply, because: keyof typeof NOT_ADDED, at: string): void {
  const all = changesOf(db, accountName, [reply.id]).get(reply.id) ?? [];
  const held = all.filter((change) => change.card && change.status === 'waiting');
  for (const change of held) settleChange(db, accountName, reply.id, { ...change, status: 'declined' }, at);
  const results: SaidPart[] = held.filter((change) => !isListItem(change)).map((change) => ({ type: 'tool_result' as const, toolUseId: change.toolUseId, text: NOT_MADE[because === 'none' ? 'no' : because === 'continued' ? 'new message' : because], failed: true }));
  const listed = held.find(isListItem);
  if (listed) {
    // One answer for the whole list, saying too what was added before, where it was stopped halfway.
    const rows = all.filter(isListItem).map((change) => ({ ...change, status: change.status === 'waiting' ? ('declined' as const) : change.status }));
    const before = rows.some((row) => row.status !== 'declined');
    results.push({ type: 'tool_result', toolUseId: listOwnerOf(listed.toolUseId)!, text: before ? listResult(rows, `${NOT_ADDED_REST[because]} What became of each Item:`) : NOT_ADDED[because], failed: true });
  }
  if (results.length > 0) addMessages(db, accountName, reply, [{ role: 'tools', content: results }], at);
  if (reply.status === 'waiting') db.update(assistantReplies).set({ status: 'done', settledAt: at }).where(and(ofAccount(accountName), eq(assistantReplies.id, reply.id))).run();
}

/** What Yes or No on a card comes to. */
export type CardAnswered =
  /** No reply of this account has that id. */
  | { outcome: 'none' }
  /** What was kept of a list is not what it proposed, or has an Item with no title: nothing was changed, and why. */
  | { outcome: 'invalid'; why: string }
  /** The reply is not waiting at a card (it was answered already, in this tab or another), or No was just pressed: the reply as it stands. */
  | { outcome: 'answered'; reply: AssistantReply; remembersFrom: number | null }
  /** Yes: the reply runs again, to make the changes saved on its card and then say what happened. */
  | { outcome: 'yes'; reply: SavedReply; said: SaidMessage[]; changes: ChangeAsked[]; all: ChangeAsked[]; remembersFrom: number | null };

/**
 * Yes or No on the card of `replyId`. **Only a reply waiting at its card is
 * answered**, in one transaction, so a second press, in this tab or another,
 * finds it answered and makes nothing twice. Yes sets it running and hands back
 * exactly the changes saved on the card; Claude is not asked again what they were.
 */
export function answerCard(db: AccountDb, accountName: string, replyId: string, yes: boolean, kept: readonly AssistantKeptItem[] | undefined, at: string): CardAnswered {
  return db.transaction((tx) => {
    // Nothing is running here, or the runner would have followed it: a reply saved as running was cut off.
    interruptAllBut(tx, accountName, null, at);
    const reply = tx.select(replyColumns).from(assistantReplies).where(and(ofAccount(accountName), eq(assistantReplies.id, replyId))).get();
    if (!reply) return { outcome: 'none' as const };
    const asItStands = (): CardAnswered => {
      const now = tx.select(replyColumns).from(assistantReplies).where(and(ofAccount(accountName), eq(assistantReplies.id, replyId))).get()!;
      return {
        outcome: 'answered',
        reply: shownReply(now, saidBetween(tx, accountName, now.position, now.position), changesOf(tx, accountName, [now.id]).get(now.id)),
        remembersFrom: startOf(tx, accountName, now.position),
      };
    };
    const listed = (changesOf(tx, accountName, [reply.id]).get(reply.id) ?? []).filter(isListItem);
    const waitingOn = listed.filter((change) => change.status === 'waiting');
    // A list stopped halfway is still answered, but only while it is the last reply: the next message declines it.
    const open = waitingOn.length > 0 && (reply.status === 'waiting' || (reply.id === newestReply(tx, accountName)?.id && ['stopped', 'interrupted', 'failed'].includes(reply.status)));
    if (!open && reply.status !== 'waiting') return asItStands();
    if (!yes) {
      declineCard(tx, accountName, reply, 'no', at);
      return asItStands();
    }
    if (open) {
      const read = readKept(
        waitingOn.map((change): ListedItem => ({ id: change.toolUseId, title: change.shown.title, proposal: change.shown.proposal! })),
        new Set(listed.map((change) => change.toolUseId)),
        kept ?? [],
      );
      if (!read.ok) return { outcome: 'invalid', why: read.why };
      // Nothing kept: nothing is added, and Claude is told with its next message.
      if (read.kept.length === 0) {
        declineCard(tx, accountName, reply, 'none', at);
        return asItStands();
      }
      for (const change of waitingOn) {
        const edited = read.kept.find((one) => one.id === change.toolUseId);
        // Unticked, or edited as the person left it: only what a person may edit changes.
        if (!edited) settleChange(tx, accountName, reply.id, { ...change, status: 'declined' }, at);
        else tx.update(assistantChanges).set({ shown: JSON.stringify({ card: true, ...change.shown, title: edited.title, proposal: edited.proposal }) }).where(and(eq(assistantChanges.tenantId, accountName), eq(assistantChanges.id, changeId(reply.id, change.toolUseId)))).run();
      }
    }
    tx.update(assistantReplies).set({ status: 'running', settledAt: null, reason: null }).where(and(ofAccount(accountName), eq(assistantReplies.id, replyId))).run();
    const memory = memoryIn(questionOf(tx, accountName, reply.position)) ?? { fromReply: 0, lookupsFromReply: 0 };
    const all = changesOf(tx, accountName, [reply.id]).get(reply.id) ?? [];
    return {
      outcome: 'yes' as const,
      reply: { ...reply, status: 'running' as const, reason: null, settledAt: null },
      said: within(memory, saidBetween(tx, accountName, memory.fromReply, reply.position)),
      changes: all.filter((change) => change.card && change.status === 'waiting'),
      all,
      remembersFrom: memory.fromReply === 0 ? null : memory.fromReply,
    };
  });
}

/** The latest reply of the account. */
function newestReply(db: Db, accountName: string): SavedReply | undefined {
  return db.select(replyColumns).from(assistantReplies).where(ofAccount(accountName)).orderBy(desc(assistantReplies.position)).limit(1).get();
}

/** The conversation's first reply. */
function firstReply(db: Db, accountName: string): SavedReply | undefined {
  return db.select(replyColumns).from(assistantReplies).where(ofAccount(accountName)).orderBy(asc(assistantReplies.position)).limit(1).get();
}

/** The message a reply answers, which carries how much of the conversation it was given. */
function questionOf(db: Db, accountName: string, position: number): SaidMessage | undefined {
  const row = db
    .select({ content: assistantMessages.content })
    .from(assistantMessages)
    .where(and(eq(assistantMessages.tenantId, accountName), eq(assistantMessages.position, position * MESSAGES_PER_REPLY)))
    .get();
  return row && { replyPosition: position, role: 'person', content: JSON.parse(row.content) as SaidMessage['content'] };
}

/** The first reply Claude remembered when it wrote the one at `position`, or null where that is all of them. */
function startOf(db: Db, accountName: string, position: number): number | null {
  const from = memoryIn(questionOf(db, accountName, position))?.fromReply ?? 0;
  return from === 0 ? null : from;
}

function interruptAllBut(db: Db, accountName: string, held: string | null, at: string): void {
  // Only the newest reply can be running, since the next is begun once it is not, so this reads one row of the index.
  const newest = db.select(replyColumns).from(assistantReplies).where(ofAccount(accountName)).orderBy(desc(assistantReplies.position)).limit(1).get();
  if (newest?.status === 'running' && newest.id !== held) settleReply(db, accountName, newest.id, 'interrupted', null, at);
}

/**
 * Saves a message and its reply, running. **The same id again begins nothing**:
 * it answers the reply the first one made, whatever became of it.
 */
export function beginReply(
  db: AccountDb,
  accountName: string,
  message: MessageSent,
  at: string,
): ReplyBegun {
  // A message always has its content, so what `begin` can refuse is never refused here.
  return begin(
    db,
    accountName,
    message.replyId,
    at,
    () => [
      { type: 'where', where: message.where },
      // Before the words, as Claude reads a file best (issue 2411). Only what they are: the bytes are in the attachments bucket.
      ...(message.files ?? []).map((file): SaidPart => ({ type: 'file', name: file.name, contentType: file.type, size: file.size, ...(file.pages ? { pages: file.pages } : {}) })),
      // Words that are only spaces are no words: Claude refuses a blank text block, and would refuse every call that remembers it.
      ...(message.text.trim() === '' ? [] : [{ type: 'text' as const, text: message.text }]),
    ],
    'new message',
  ) as ReplyBegun;
}

/** A message as the reply runner saves it: its words, where you were, and what its files are. */
export interface MessageSent {
  replyId: string;
  text: string;
  where: AssistantWhere;
  /** A PDF's `pages`, where they could be read at upload, count it for memory and money in place of its size. */
  files?: readonly (AssistantFile & { pages?: number })[];
}

/** Whether the account's conversation has a reply of this id: a message sent again, whose files are kept already. */
export function replyKnown(db: AccountDb, accountName: string, replyId: string): boolean {
  return db.select({ id: assistantReplies.id }).from(assistantReplies).where(and(ofAccount(accountName), eq(assistantReplies.id, replyId))).get() !== undefined;
}

/**
 * The files of the conversation whose first reply is `conversation`, as how many
 * each reply's message holds (issue 2411); null where that conversation is gone
 * and the one there now was begun since, whose files are not to be deleted.
 * Read before they are deleted, and the rows after, so a *New conversation*
 * stopped in between finds them again.
 */
export function conversationFiles(db: AccountDb, accountName: string, conversation: string): { replyId: string; files: number }[] | null {
  if (firstReply(db, accountName)?.id !== conversation) return null;
  // Only a message of the person's holds files, and only the one a reply begins with.
  const rows = db
    .select({ replyId: assistantMessages.replyId, content: assistantMessages.content })
    .from(assistantMessages)
    .where(and(eq(assistantMessages.tenantId, accountName), eq(assistantMessages.role, 'person'), sql`${assistantMessages.content} LIKE '%"type":"file"%'`))
    .all();
  return rows
    .map(({ replyId, content }) => ({ replyId, files: (JSON.parse(content) as SaidPart[]).filter((part) => part.type === 'file').length }))
    .filter((one) => one.files > 0);
}

/**
 * Saves *Continue* and the reply it begins, running. **Only the last reply,
 * and only while it is interrupted, or failed having itself gone on from
 * another, is gone on from**, and the new reply's id
 * is worked out from it, so a second press, in this tab or another, begins
 * nothing and gets the reply the first made. **No reply is begun with the
 * day's money spent**, so there is nothing for *Continue* to be replaced by.
 */
export function continueReply(db: AccountDb, accountName: string, from: string, where: AssistantWhere, moneyLeft: boolean, at: string): ContinueBegun {
  return begin(db, accountName, continuationOf(from), at, (latest) => {
    const goesOn = latest?.status === 'interrupted' || (latest?.status === 'failed' && isContinuation(latest.id));
    if (latest?.id !== from || !goesOn) return 'cannot';
    return moneyLeft ? [{ type: 'where', where }, { type: 'continue' }] : 'spent';
  }, 'continued');
}

function begin(
  db: AccountDb,
  accountName: string,
  replyId: string,
  at: string,
  /** What the new message holds, or why none is begun. Asked only of an id not begun before. */
  question: (latest: SavedReply | undefined) => SaidMessage['content'] | 'spent' | 'cannot',
  /** Why the card or list the last reply ends at is declined by this one: a new message counts as No, and so does going on from a list's reply. */
  declines: 'new message' | 'continued' | null = null,
): ContinueBegun {
  return db.transaction((tx) => {
    interruptAllBut(tx, accountName, null, at);
    const known = tx.select(replyColumns).from(assistantReplies).where(and(ofAccount(accountName), eq(assistantReplies.id, replyId))).get();
    if (known) {
      return {
        begun: false as const,
        reply: shownReply(known, saidBetween(tx, accountName, known.position, known.position), changesOf(tx, accountName, [known.id]).get(known.id)),
        remembersFrom: startOf(tx, accountName, known.position),
      };
    }
    const latest = tx.select(replyColumns).from(assistantReplies).where(ofAccount(accountName)).orderBy(desc(assistantReplies.position)).limit(1).get();
    const content = question(latest);
    if (content === 'spent' || content === 'cannot') return { begun: false as const, reply: null, why: content };
    // A card, or a list stopped halfway with Items still waiting, is declined by a new message.
    if (declines && latest && (latest.status === 'waiting' || (changesOf(tx, accountName, [latest.id]).get(latest.id) ?? []).some((change) => isListItem(change) && change.status === 'waiting'))) {
      declineCard(tx, accountName, latest, declines, at);
    }
    const position = (latest?.position ?? 0) + 1;
    const before = latest ? memoryIn(questionOf(tx, accountName, latest.position)) : null;
    const asked: SaidMessage = { replyPosition: position, replyId, role: 'person', content };
    const said = [...(latest ? saidBetween(tx, accountName, before?.fromReply ?? 0, latest.position) : []), asked];
    const memory = rememberedFor(position, before, said);
    asked.content.push({ type: 'memory', memory });

    const reply: SavedReply = { id: replyId, position, status: 'running', reason: null, startedAt: at, settledAt: null };
    tx.insert(assistantReplies).values({ ...reply, tenantId: accountName }).run();
    insertMessages(tx, accountName, reply.id, position, 0, [asked], at);
    return { begun: true as const, reply, said: within(memory, said), remembersFrom: memory.fromReply === 0 ? null : memory.fromReply };
  });
}

function insertMessages(
  db: Db,
  accountName: string,
  replyId: string,
  replyPosition: number,
  from: number,
  messages: readonly Pick<SaidMessage, 'role' | 'content'>[],
  at: string,
): void {
  for (const [nth, message] of messages.entries()) {
    db.insert(assistantMessages)
      .values({
        id: crypto.randomUUID(),
        tenantId: accountName,
        replyId,
        position: replyPosition * MESSAGES_PER_REPLY + from + nth,
        role: message.role,
        content: JSON.stringify(message.content),
        createdAt: at,
      })
      .run();
  }
}

/** Adds what was said to a running reply. `gone` where the conversation was deleted meanwhile, which writes nothing. */
export function addToReply(
  db: AccountDb,
  accountName: string,
  replyId: string,
  messages: readonly Pick<SaidMessage, 'role' | 'content'>[],
  at: string,
): 'added' | 'gone' {
  return db.transaction((tx) => {
    const reply = tx.select(replyColumns).from(assistantReplies).where(and(ofAccount(accountName), eq(assistantReplies.id, replyId))).get();
    if (reply?.status !== 'running') return 'gone' as const;
    addMessages(tx, accountName, reply, messages, at);
    return 'added' as const;
  });
}

/** Adds messages after the last one of a reply. */
function addMessages(db: Db, accountName: string, reply: SavedReply, messages: readonly Pick<SaidMessage, 'role' | 'content'>[], at: string): void {
  const last = db
    .select({ position: sql<number>`max(${assistantMessages.position})` })
    .from(assistantMessages)
    .where(
      and(
        eq(assistantMessages.tenantId, accountName),
        gte(assistantMessages.position, reply.position * MESSAGES_PER_REPLY),
        lt(assistantMessages.position, (reply.position + 1) * MESSAGES_PER_REPLY),
      ),
    )
    .get();
  insertMessages(db, accountName, reply.id, reply.position, (last?.position ?? 0) - reply.position * MESSAGES_PER_REPLY + 1, messages, at);
}

/** Ends a running reply; one already ended, or deleted, keeps what it is. */
export function settleReply(
  db: Db,
  accountName: string,
  replyId: string,
  status: AssistantReplyStatus,
  reason: AssistantFailure | null,
  at: string,
): void {
  db.update(assistantReplies)
    .set({ status, reason, settledAt: at })
    .where(and(ofAccount(accountName), eq(assistantReplies.id, replyId), eq(assistantReplies.status, 'running')))
    .run();
}

/**
 * Deletes the conversation whose first reply is `conversation`, whole, in one
 * transaction. Any other id deletes nothing: that conversation is already gone,
 * and the one there now was begun since.
 */
export function deleteConversation(db: AccountDb, accountName: string, conversation: string): 'deleted' | 'nothing' {
  return db.transaction((tx) => {
    if (firstReply(tx, accountName)?.id !== conversation) return 'nothing' as const;
    tx.delete(assistantChanges).where(eq(assistantChanges.tenantId, accountName)).run();
    tx.delete(assistantMessages).where(eq(assistantMessages.tenantId, accountName)).run();
    tx.delete(assistantReplies).where(ofAccount(accountName)).run();
    return 'deleted' as const;
  });
}
