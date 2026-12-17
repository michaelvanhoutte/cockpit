import { z } from 'zod';

/**
 * The assistant's chat as the Worker and the tab speak of it ("Assistant:
 * Claude's own app can't see where you are in Cockpit: ask from a chat beside
 * the Dashboard and get an answer about your Items", issue 2406). Its own entry
 * point (`@cockpit/shared/assistant`), outside the package's index, so the app
 * fetches it with the chat rather than in its first download.
 *
 * **A tab meets a newer Worker after a deploy**, so a part or an event of a kind
 * it does not know is left out, never an error.
 */

/** The most characters one message may hold: several pages of pasted notes. */
export const ASSISTANT_MESSAGE_LIMIT = 20_000;

/** The most picked rows sent with a message. */
export const ASSISTANT_PICKED_LIMIT = 200;

/** How many replies one read of the conversation carries. */
export const ASSISTANT_REPLIES_PAGE = 20;

/**
 * Where you are when you send a message, so "this" and "these" work. **Names of
 * the Workspace and Dashboard and ids of Items only**: no Item's words leave
 * unless Claude looks them up.
 */
export const assistantWhereSchema = z.object({
  workspace: z.string().max(200).nullable(),
  dashboard: z.string().max(200).nullable(),
  openItemId: z.string().max(64).nullable(),
  pickedItemIds: z.array(z.string().max(64)).max(ASSISTANT_PICKED_LIMIT),
  /** The day it is for the person, which "overdue" and "tomorrow" count from. */
  today: z.iso.date(),
  timeZone: z.string().max(64),
});
export type AssistantWhere = z.infer<typeof assistantWhereSchema>;

/** One message sent: `replyId` is made by the tab, so the same message sent again is not a second reply. */
export const assistantMessageSchema = z.object({
  replyId: z.uuid(),
  text: z
    .string()
    .max(ASSISTANT_MESSAGE_LIMIT)
    .refine((text) => text.trim() !== '', 'a message needs words'),
  where: assistantWhereSchema,
});
export type AssistantMessage = z.infer<typeof assistantMessageSchema>;

/** What *Continue* sends: where you are now. Which reply it goes on from is in the address. */
export const assistantContinueSchema = z.object({ where: assistantWhereSchema });

const CONTINUATION = /^(.+)\.continued(\d*)$/;

/** Whether a reply is one that went on from another, which is all its id says. */
export const isContinuation = (id: string): boolean => CONTINUATION.test(id);

/**
 * The id of the reply that goes on from `from`, an interrupted reply or a
 * continuation that failed. **Worked out, not made up by a tab**, so two tabs
 * pressing *Continue* name the same reply, and the second finds the first's.
 * It counts instead of appending, so a chain's ids stay the first one's length
 * and a counter: `id.continued`, `id.continued2`, `id.continued3`.
 */
export function continuationOf(from: string): string {
  const of = CONTINUATION.exec(from);
  return of ? `${of[1]}.continued${Number(of[2] || 1) + 1}` : `${from}.continued`;
}

/** `waiting` is a reply whose card waits for Yes or No; nothing here makes one yet. */
export const ASSISTANT_REPLY_STATUSES = ['running', 'waiting', 'done', 'stopped', 'failed', 'interrupted'] as const;
export type AssistantReplyStatus = (typeof ASSISTANT_REPLY_STATUSES)[number];

/** Why a reply failed. The tab has the words for each. */
export const ASSISTANT_FAILURES = [
  /** Claude did not answer, or broke off. */
  'unreachable',
  /** This Cockpit has no key for Claude. */
  'no-key',
  /** The day's money is spent. */
  'spent',
  /** It reached the most it may write in one answer. */
  'too-long',
  /** Claude declined to answer. */
  'declined',
  /** Something in Cockpit went wrong. */
  'error',
] as const;
export type AssistantFailure = (typeof ASSISTANT_FAILURES)[number];

/** A stretch of Claude's words. `id` is the same while words are added to it. */
const wordsPartSchema = z.object({ kind: z.literal('words'), id: z.string(), text: z.string() });
/** Something Claude looked up: which tool, and how it went. Never what it read. */
const lookupPartSchema = z.object({
  kind: z.literal('lookup'),
  id: z.string(),
  tool: z.string(),
  state: z.enum(['running', 'done', 'failed']),
});
export const assistantPartSchema = z.discriminatedUnion('kind', [wordsPartSchema, lookupPartSchema]);
export type AssistantPart = z.infer<typeof assistantPartSchema>;

/**
 * How a reply stands, and why it failed. One this version does not know, which
 * a newer Worker or one since rolled back can have saved, reads as interrupted
 * and as something gone wrong: the conversation around it has to stay readable.
 */
const statusSchema = z.enum(ASSISTANT_REPLY_STATUSES).catch('interrupted');
const reasonSchema = z.enum(ASSISTANT_FAILURES).nullable().catch('error');
export const assistantSettledSchema = z.object({ status: statusSchema, reason: reasonSchema });

/** One message of yours and everything the assistant answered it with. */
export const assistantReplySchema = z.object({
  id: z.string(),
  /** Its place in the conversation, oldest first; what an earlier page is asked for by. */
  position: z.number().int(),
  asked: z.string(),
  parts: z.array(assistantPartSchema),
  status: statusSchema,
  reason: reasonSchema,
  startedAt: z.string(),
  settledAt: z.string().nullable(),
});
export type AssistantReply = z.infer<typeof assistantReplySchema>;

export const assistantConversationSchema = z.object({
  /** The id of the conversation's first reply, which names the conversation; null while there is none. */
  conversation: z.string().nullable(),
  /** Oldest first. */
  replies: z.array(assistantReplySchema),
  /** Whether replies before these exist. */
  earlier: z.boolean(),
  /** The position of the first reply Claude still remembers. */
  remembersFrom: z.number().int().nullable(),
});
export type AssistantConversation = z.infer<typeof assistantConversationSchema>;

/** What a reply's stream carries. The first event is always `reply`, with all there is so far. */
export type AssistantEvent =
  | { type: 'reply'; reply: AssistantReply; remembersFrom: number | null }
  /** Words to add at the end of one part, which is begun by the first of them. */
  | { type: 'words'; part: string; text: string }
  /** A part begun, or the same part changed. */
  | { type: 'part'; part: AssistantPart }
  | { type: 'settled'; status: AssistantReplyStatus; reason: AssistantFailure | null; settledAt: string };

/** The reply with one event taken in, so the Worker and the tab build the same one. */
export function replyAfter(reply: AssistantReply, event: AssistantEvent): AssistantReply {
  switch (event.type) {
    case 'reply':
      return event.reply;
    case 'words': {
      const last = reply.parts.find((part) => part.id === event.part);
      if (last === undefined) return { ...reply, parts: [...reply.parts, { kind: 'words', id: event.part, text: event.text }] };
      return {
        ...reply,
        parts: reply.parts.map((part) => (part === last && part.kind === 'words' ? { ...part, text: part.text + event.text } : part)),
      };
    }
    case 'part':
      return reply.parts.some((part) => part.id === event.part.id)
        ? { ...reply, parts: reply.parts.map((part) => (part.id === event.part.id ? event.part : part)) }
        : { ...reply, parts: [...reply.parts, event.part] };
    case 'settled':
      // A lookup still running when its reply ended will not finish.
      return {
        ...reply,
        parts: reply.parts.map((part) => (part.kind === 'lookup' && part.state === 'running' ? { ...part, state: 'failed' as const } : part)),
        status: event.status,
        reason: event.reason,
        settledAt: event.settledAt,
      };
    default:
      return reply;
  }
}

/** Why a message was not taken: another reply is running, and the text stays with the person. */
export const assistantBusySchema = z.object({ error: z.string(), busy: z.literal(true) });
