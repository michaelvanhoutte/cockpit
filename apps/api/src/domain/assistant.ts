import { cutTo } from '@cockpit/shared';
import type {
  AssistantFailure,
  AssistantPart,
  AssistantReply,
  AssistantReplyStatus,
  AssistantWhere,
} from '@cockpit/shared/assistant';

/**
 * The assistant's conversation as it is saved, how much of it Claude is sent
 * and what the chat is shown of it ("Assistant: Claude's own app can't see where
 * you are in Cockpit: ask from a chat beside the Dashboard and get an answer
 * about your Items", issue 2406). Decisions over rows already read, so they are
 * proved with nothing real (tests/unit/domain/assistant.test.ts).
 */

/** Who a saved message is from: you, Claude, or the tools Claude asked to look something up. */
export type SaidBy = 'person' | 'assistant' | 'tools';

/**
 * What a saved message is made of. **A part of a kind this release does not
 * know is left out**, of the chat and of what Claude is sent, so a conversation
 * saved by a newer release still reads after a rollback.
 */
export type SaidPart =
  | { type: 'text'; text: string }
  /** Where you were when you sent it. */
  | { type: 'where'; where: AssistantWhere }
  /** What *Continue* saves in place of words: the reply goes on from the one before it. */
  | { type: 'continue' }
  /** How much of the conversation the reply to this message was given (`rememberedFor`). */
  | { type: 'memory'; memory: Memory }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  /** `shows`: what the chat draws for a tool that shows something (cards, a chart), kept with the answer so a reload draws it again. Claude is not sent it. */
  | { type: 'tool_result'; toolUseId: string; text: string; failed: boolean; shows?: Shown };

/** Cards or a chart as a tool saved them: the chat's part without the id, which is the tool call's. */
export type Shown = DistributiveOmit<Extract<AssistantPart, { kind: 'items' | 'chart' }>, 'id'>;
type DistributiveOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;

/** A message as it is saved. */
export interface SaidMessage {
  replyPosition: number;
  role: SaidBy;
  content: SaidPart[];
}

/** A reply's own row. */
export interface SavedReply {
  id: string;
  position: number;
  status: AssistantReplyStatus;
  reason: AssistantFailure | null;
  startedAt: string;
  settledAt: string | null;
}

/**
 * How far apart two replies' messages are numbered, so the messages of a run of
 * replies are one range of the index. A reply has far fewer: two for each of at
 * most 25 calls, and the question.
 */
export const MESSAGES_PER_REPLY = 1_000;

/** How much of the conversation Claude is sent, in tokens. */
export const MEMORY_TOKENS = 30_000;

/** What is left of it each time it is cut back, so the next cut is a good way off and the start stays put until then. */
export const MEMORY_AFTER_A_CUT = 15_000;

/** What an earlier lookup's answer is cut to once the conversation has passed `MEMORY_TOKENS`. */
export const OLD_LOOKUP_CHARACTERS = 500;

/**
 * About how many tokens a text is. **An estimate on the high side**: Anthropic
 * counts them only in its answer, and English runs to about four characters a
 * token, other languages to fewer.
 */
export const tokensIn = (text: string): number => Math.ceil(text.length / 3);

/**
 * The most characters one lookup gives Claude, and all the lookups of one reply
 * together. One Item whole always fits the first (its description runs to
 * 60,000). The second keeps what a call sends near the 25 cents by which a reply
 * may pass the day's dollar, and inside what the model reads.
 */
export const LOOKUP_CHARACTERS = 100_000;
export const LOOKUPS_PER_REPLY_CHARACTERS = 300_000;

/** A lookup's answer as Claude is given it, with `left` characters still to give in this reply. */
export function fitted<T extends { text: string; failed: boolean }>(found: T, left: number): T {
  if (left <= 0) return { ...found, text: 'This reply has looked up as much as it may. Answer from what you have, and say what you did not read.', failed: true };
  const most = Math.min(left, LOOKUP_CHARACTERS);
  if (found.text.length <= most) return found;
  return { ...found, text: `${cutTo(found.text, most)}\n(Cut short here, as it was too long. Ask for less at once: fewer ids, or a narrower search.)` };
}

/**
 * How fast Claude is taken to write, in tokens a second, thinking included: on
 * the high side for the assistant's model, since what it wrote unseen is never told.
 */
const TOKENS_A_SECOND = 100;

/** About what Claude had written of an answer Cockpit ended after `ms` milliseconds, `most` being what it may write. */
export function tokensOutWhenStopped(heard: string, ms: number, most: number): number {
  return Math.min(Math.max(tokensIn(heard), Math.ceil((ms / 1000) * TOKENS_A_SECOND)), most);
}

/** Where the person was when they sent the message the reply at `position` answers: what the tools that name "the open Dashboard" mean. */
export function whereOf(said: readonly SaidMessage[], position: number): AssistantWhere | null {
  for (const message of said.toReversed()) {
    if (message.role !== 'person' || message.replyPosition !== position) continue;
    const found = message.content.find((part) => part.type === 'where');
    if (found) return found.where;
  }
  return null;
}

/** Which part of the conversation Claude is sent: the replies from `fromReply` on, with the lookups of those before `lookupsFromReply` cut short. */
export interface Memory {
  fromReply: number;
  lookupsFromReply: number;
}

const WHOLE: Memory = { fromReply: 0, lookupsFromReply: 0 };

/** The memory saved with a message, or null where it holds none. */
export function memoryIn(message: SaidMessage | undefined): Memory | null {
  return message?.content.find((part) => part.type === 'memory')?.memory ?? null;
}

/**
 * What Claude remembers for the reply at `position`, given what it remembered
 * for the one before and everything said since that start, the new message
 * included.
 *
 * **It moves in large steps or not at all.** While what there is fits
 * `MEMORY_TOKENS`, the start stays where it was, so the request begins with the
 * same words as the one before and Anthropic charges them at its cached price.
 * Past it, the earlier lookups are cut short first, since an answer still reads
 * without the lists behind it, and then whole replies go from the front until
 * `MEMORY_AFTER_A_CUT` is left. It always starts at a message of yours, and the
 * newest is always in it.
 */
export function rememberedFor(position: number, before: Memory | null, said: readonly SaidMessage[]): Memory {
  const memory = cutBack(position, before, said);
  return said.at(-1)?.replyPosition === position && isContinue(said.at(-1)!) ? keepingWhatContinues(memory, said, position) : memory;
}

const isContinue = (message: SaidMessage): boolean => message.content.some((part) => part.type === 'continue');

function cutBack(position: number, before: Memory | null, said: readonly SaidMessage[]): Memory {
  const memory = before ?? WHOLE;
  if (sizeOf(within(memory, said)) <= MEMORY_TOKENS) return memory;
  const starts = [...new Set(said.map((message) => message.replyPosition))]
    .filter((start) => start >= memory.fromReply && start <= position)
    .toSorted((one, other) => one - other);
  for (const start of starts) {
    const cut = { fromReply: start, lookupsFromReply: position };
    if (sizeOf(within(cut, said)) <= MEMORY_AFTER_A_CUT) return cut;
  }
  return { fromReply: position, lookupsFromReply: position };
}

/**
 * `memory` with the question that the *Continue* at `position` goes on from
 * still in it, and the lookups of that reply whole. *Continue* has no words of
 * its own, so a start after the question leaves Claude only the line to go on.
 * A reply that went on from another is itself a *Continue*, so it goes back to
 * the first question of the chain.
 */
function keepingWhatContinues(memory: Memory, said: readonly SaidMessage[], position: number): Memory {
  let start = position - 1;
  while (start > 1) {
    const asks = said.find((message) => message.role === 'person' && message.replyPosition === start);
    if (!asks || !isContinue(asks)) break;
    start -= 1;
  }
  return { fromReply: Math.min(memory.fromReply, start), lookupsFromReply: Math.min(memory.lookupsFromReply, start) };
}

/** The messages Claude is sent for a memory: from its start on, the older lookups cut short. */
export function within(memory: Memory, said: readonly SaidMessage[]): SaidMessage[] {
  return said
    .filter((message) => message.replyPosition >= memory.fromReply)
    .map((message) =>
      message.role === 'tools' && message.replyPosition < memory.lookupsFromReply
        ? { ...message, content: message.content.map((part) => (part.type === 'tool_result' ? cutShort(part) : part)) }
        : message,
    );
}

function cutShort(part: Extract<SaidPart, { type: 'tool_result' }>): SaidPart {
  if (part.text.length <= OLD_LOOKUP_CHARACTERS) return part;
  return { ...part, text: `${cutTo(part.text, OLD_LOOKUP_CHARACTERS)}\n(Cut short. Look it up again for the rest.)` };
}

/** What Claude is sent of a part, in size: the memory is not sent, and `shows` is only for the chat to draw. */
const sentOf = (part: SaidPart): unknown => {
  if (part.type !== 'tool_result' || !part.shows) return part;
  const { shows: _drawn, ...sent } = part;
  return sent;
};

const sizeOf = (said: readonly SaidMessage[]): number =>
  said.reduce((sum, message) => sum + tokensIn(JSON.stringify(message.content.filter((part) => part.type !== 'memory').map(sentOf))), 0);

/**
 * A saved reply as the chat is shown it: your words, and Claude's words and
 * lookups in the order they came. What a lookup read stays in Cockpit's store
 * and Claude's request; the chat says only that it was made.
 */
export function shownReply(reply: SavedReply, said: readonly SaidMessage[]): AssistantReply {
  const own = said.filter((message) => message.replyPosition === reply.position);
  const results = new Map(
    own.flatMap((message) => message.content.flatMap((part) => (part.type === 'tool_result' ? [[part.toolUseId, part] as const] : []))),
  );
  const parts: AssistantPart[] = [];
  let asked = '';
  for (const message of own) {
    for (const [at, part] of message.content.entries()) {
      if (part.type === 'text' && message.role === 'person') asked += part.text;
      if (part.type === 'text' && message.role === 'assistant') parts.push({ kind: 'words', id: `${parts.length}-${at}`, text: part.text });
      if (part.type === 'tool_use') {
        // One with no answer saved was cut off while it was being made.
        const answer = results.get(part.id);
        if (answer?.shows && !answer.failed) parts.push({ ...answer.shows, id: part.id });
        else parts.push({ kind: 'lookup', id: part.id, tool: part.name, state: answer && !answer.failed ? 'done' : 'failed' });
      }
    }
  }
  return {
    id: reply.id,
    position: reply.position,
    asked,
    parts,
    status: reply.status,
    reason: reply.reason,
    startedAt: reply.startedAt,
    settledAt: reply.settledAt,
  };
}

/** How much one account may spend on the assistant in a UTC day, in dollars at Cockpit's own price list. */
export const ASSISTANT_DOLLARS_PER_DAY = 1;

/** What is kept of the day: the UTC day, as `2026-12-17`, and the dollars spent in it. */
export interface AssistantSpending {
  day: string;
  dollars: number;
}

/** What has been spent in the UTC day `at` falls in. */
export function spentOn(at: string, kept: AssistantSpending | undefined): number {
  return kept?.day === at.slice(0, 10) ? kept.dollars : 0;
}

/** What to keep once `dollars` more are spent at `at`. A call that ends just after midnight counts for the new day. */
export function spentAlso(at: string, dollars: number, kept: AssistantSpending | undefined): AssistantSpending {
  return { day: at.slice(0, 10), dollars: spentOn(at, kept) + dollars };
}
