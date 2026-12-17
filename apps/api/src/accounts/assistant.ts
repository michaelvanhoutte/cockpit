import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { ASSISTANT_REPLIES_PAGE, continuationOf, type AssistantFailure, type AssistantReply, type AssistantReplyStatus, type AssistantWhere } from '@cockpit/shared/assistant';
import {
  MESSAGES_PER_REPLY,
  memoryIn,
  keepingWhatContinues,
  rememberedFor,
  shownReply,
  within,
  type SaidMessage,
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
  const earlier = newest.length > rows.length;
  return {
    conversation: earlier ? firstReply(db, accountName)!.id : first.id,
    replies: rows.map((row) => shownReply(row, said)),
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
    .select({ position: assistantMessages.position, role: assistantMessages.role, content: assistantMessages.content })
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
    .map(({ position, role, content }) => ({
      replyPosition: Math.floor(position / MESSAGES_PER_REPLY),
      role,
      content: JSON.parse(content) as SaidMessage['content'],
    }));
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
  message: { replyId: string; text: string; where: AssistantWhere },
  at: string,
): ReplyBegun {
  // A message always has its content, so what `begin` can refuse is never refused here.
  return begin(db, accountName, message.replyId, at, () => [
    { type: 'where', where: message.where },
    { type: 'text', text: message.text },
  ]) as ReplyBegun;
}

/**
 * Saves *Continue* and the reply it begins, running. **Only the last reply,
 * and only while it is interrupted, is gone on from**, and the new reply's id
 * is worked out from it, so a second press, in this tab or another, begins
 * nothing and gets the reply the first made. **No reply is begun with the
 * day's money spent**, so there is nothing for *Continue* to be replaced by.
 */
export function continueReply(db: AccountDb, accountName: string, from: string, where: AssistantWhere, moneyLeft: boolean, at: string): ContinueBegun {
  return begin(db, accountName, continuationOf(from), at, (latest) => {
    if (latest?.id !== from || latest.status !== 'interrupted') return 'cannot';
    return moneyLeft ? [{ type: 'where', where }, { type: 'continue' }] : 'spent';
  });
}

function begin(
  db: AccountDb,
  accountName: string,
  replyId: string,
  at: string,
  /** What the new message holds, or why none is begun. Asked only of an id not begun before. */
  question: (latest: SavedReply | undefined) => SaidMessage['content'] | 'spent' | 'cannot',
): ContinueBegun {
  return db.transaction((tx) => {
    interruptAllBut(tx, accountName, null, at);
    const known = tx.select(replyColumns).from(assistantReplies).where(and(ofAccount(accountName), eq(assistantReplies.id, replyId))).get();
    if (known) {
      return {
        begun: false as const,
        reply: shownReply(known, saidBetween(tx, accountName, known.position, known.position)),
        remembersFrom: startOf(tx, accountName, known.position),
      };
    }
    const latest = tx.select(replyColumns).from(assistantReplies).where(ofAccount(accountName)).orderBy(desc(assistantReplies.position)).limit(1).get();
    const content = question(latest);
    if (content === 'spent' || content === 'cannot') return { begun: false as const, reply: null, why: content };
    const position = (latest?.position ?? 0) + 1;
    const before = latest ? memoryIn(questionOf(tx, accountName, latest.position)) : null;
    const asked: SaidMessage = { replyPosition: position, role: 'person', content };
    const said = [...(latest ? saidBetween(tx, accountName, before?.fromReply ?? 0, latest.position) : []), asked];
    const remembered = rememberedFor(position, before, said);
    const memory = content.some((part) => part.type === 'continue') && latest ? keepingWhatContinues(remembered, latest.position) : remembered;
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
    const last = tx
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
    insertMessages(tx, accountName, replyId, reply.position, (last?.position ?? 0) - reply.position * MESSAGES_PER_REPLY + 1, messages, at);
    return 'added' as const;
  });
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
