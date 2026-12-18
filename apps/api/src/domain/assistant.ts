import { cutTo } from '@cockpit/shared';
import type {
  AssistantChange,
  AssistantChangeState,
  AssistantFailure,
  AssistantFile,
  AssistantListPart,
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
  /**
   * A file sent with the message (issue 2411): its name, type and size, never its
   * bytes, which are in the attachments bucket under `conversationFileKey`, the
   * `n`th file of its message. `data`, the bytes as base64, is only ever put on it
   * in memory, for the call to Claude, and never saved.
   */
  | { type: 'file'; name: string; contentType: string; size: number; pages?: number; data?: string; unsent?: 'gone' | 'too-large' }
  /** How much of the conversation the reply to this message was given (`rememberedFor`). */
  | { type: 'memory'; memory: Memory }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  /** What the model sent, word for word, for an answer that ended at a card: it goes back to it once the card is answered, its thinking with it. Not shown. */
  | { type: 'sent'; blocks: unknown[] }
  /** `shows`: what the chat draws for a tool that shows something (cards, a chart), kept with the answer so a reload draws it again. Claude is not sent it. */
  | { type: 'tool_result'; toolUseId: string; text: string; failed: boolean; shows?: Shown };

/** Cards or a chart as a tool saved them: the chat's part without the id, which is the tool call's. */
export type Shown = DistributiveOmit<Extract<AssistantPart, { kind: 'items' | 'chart' }>, 'id'>;
type DistributiveOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;

/** A message as it is saved. */
export interface SaidMessage {
  replyPosition: number;
  /** The reply it belongs to, where it was read back with it: what names the files of a message. */
  replyId?: string;
  role: SaidBy;
  content: SaidPart[];
}

/**
 * How a change is saved ("Assistant: it can talk about your Items but not
 * change them", issue 2409): `waiting` on a card, `started` before it is made,
 * then `done` or `refused`; `declined` for one a card held that was answered
 * No, or by a new message.
 */
export type ChangeStatus = 'waiting' | 'started' | 'done' | 'refused' | 'declined';

/** A change as it is saved, with what the chat says of it. */
export interface SavedChange {
  toolUseId: string;
  status: ChangeStatus;
  /** Held on a card for Yes or No. */
  card: boolean;
  shown: Omit<AssistantChange, 'id' | 'state'>;
}

/** What Claude is told of a change a card held that was not made, by why. */
export const NOT_MADE = {
  no: 'The user pressed No on the card, so this was not done.',
  'new message': 'The user wrote a new message instead of answering the card, so this was not done.',
} as const;

/** What Claude is told of a change a card held, once the user pressed Yes, before the tool's own answer. */
export const MADE_ON_YES = 'The user pressed Yes on the card.';

/**
 * What Claude is told of a list of proposed Items that was not added ("Assistant:
 * turning a page of pasted notes into Items means adding them one by one:
 * propose a list you edit before any is added", issue 2410), by why.
 */
export const NOT_ADDED = {
  no: 'The user cancelled the list, so none of it was added.',
  'new message': 'The user wrote a new message instead of answering the list, so none of it was added.',
  none: 'The user kept none of the Items on the list, so none was added.',
  continued: 'The reply was gone on from before the user answered the list, so none of it was added.',
} as const;

/** The same, for a list stopped halfway, where some Items were added before: each Item's own line follows it. */
export const NOT_ADDED_REST = {
  no: 'The user cancelled the list, so the rest of it was not added.',
  'new message': 'The user wrote a new message instead of answering the list, so the rest of it was not added.',
  none: 'The user kept none of the Items still waiting on the list, so the rest of it was not added.',
  continued: 'The reply was gone on from before the user answered the list, so the rest of it was not added.',
} as const;

/** Whether what a call was answered with says a card or a list was declined, so the reply ended there and its question is not one that was cut off. */
export const wasDeclined = (text: string): boolean => (Object.values(NOT_MADE) as string[]).includes(text) || [...Object.values(NOT_ADDED), ...Object.values(NOT_ADDED_REST)].some((words) => text.startsWith(words));

/**
 * A list's Items are saved as changes of their own, each with its own outcome,
 * under the list's tool call id and a number: `toolu_1~2` is the second Item of
 * the list `toolu_1` asked for. A tool call's id never holds the mark.
 */
const OF_A_LIST = '~';
export const listItemId = (listId: string, nth: number): string => `${listId}${OF_A_LIST}${nth}`;
export const listOwnerOf = (toolUseId: string): string | null => (toolUseId.includes(OF_A_LIST) ? toolUseId.slice(0, toolUseId.indexOf(OF_A_LIST)) : null);

/** Whether a saved change is an Item of a list of proposed Items rather than a change of its own. */
export const isListItem = (change: Pick<SavedChange, 'shown'>): boolean => change.shown.proposal !== undefined;

/** What the chat shows a saved change as, given how its reply stands: one begun in a reply no longer running may have been made, and one a card held that was never begun was not. */
export function changeStateOf(status: ChangeStatus, reply: AssistantReplyStatus): AssistantChangeState {
  if (status === 'waiting') return reply === 'waiting' || reply === 'running' ? 'asked' : 'declined';
  if (status === 'started') return reply === 'running' ? 'making' : 'unknown';
  return status;
}

/** What the chat shows an Item of a list as: one still waiting stays so, whatever became of its reply, since a list stopped halfway is added again. */
export function listItemStateOf(status: ChangeStatus, reply: AssistantReplyStatus): AssistantChangeState {
  if (status === 'waiting') return 'asked';
  if (status === 'started') return reply === 'running' ? 'making' : 'unknown';
  return status;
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

/** The most a picture costs, in tokens: what Claude reads the largest at. */
export const PICTURE_TOKENS = 4_784;

/**
 * What one page of a PDF costs, in tokens, **on the high side**: Claude reads each
 * page as text, up to about 3,000 tokens, and as a picture of the page, which
 * Anthropic counted at about 1,600 for an A4 page. Counted as a whole picture
 * instead, a PDF of four pages would fill the conversation's memory by itself.
 */
export const PDF_PAGE_TOKENS = 3_000 + 1_600;

/**
 * About how many tokens a file sent with a message is, **on the high side**, as
 * `tokensIn` is for text (issue 2411). A picture is counted at the most one can
 * cost, a PDF by its pages where they were read at upload. Where they could not be
 * read, a PDF counts a token for every 20 bytes and 3,000 at least: about right
 * for a page or two of text, over for a scan and under for a long text.
 */
export function tokensInFile(contentType: string, size: number, pages?: number): number {
  if (contentType.startsWith('image/')) return PICTURE_TOKENS;
  return pages ? pages * PDF_PAGE_TOKENS : Math.max(3_000, Math.ceil(size / 20));
}

/**
 * About how many tokens a call sends, from what it sends: its text as `tokensIn`
 * counts it, and each picture or PDF in it as `tokensInFile`, not its base64,
 * which would count a 3 MB picture as a million tokens. A PDF counts its pages
 * where `files`, the parts it was sent from, know them. For the money a call may
 * cost before it is made, and for a call cut off before Anthropic said what it read.
 */
export function tokensSent(sent: unknown, files: readonly SaidPart[] = []): number {
  const pages = new Map(files.flatMap((part) => (part.type === 'file' && part.data !== undefined && part.pages ? [[part.data, part.pages] as const] : [])));
  let fileTokens = 0;
  const text = JSON.stringify(sent, (key, value: unknown) => {
    const block = value as { type?: unknown; source?: { type?: unknown; media_type?: unknown; data?: unknown } } | null;
    if (block && (block.type === 'image' || block.type === 'document') && block.source?.type === 'base64' && typeof block.source.data === 'string') {
      fileTokens += tokensInFile(String(block.source.media_type), (block.source.data.length * 3) / 4, pages.get(block.source.data));
      return { type: block.type };
    }
    return value;
  });
  return tokensIn(text) + fileTokens;
}

/**
 * The most bytes of files one call to Claude sends: the newest message's whole,
 * then earlier ones while they fit. As large as one message's files, so the reply
 * runner holds their base64 and the request written from it well inside the 128
 * MB a Worker has, and the request inside the 32 MB Claude takes.
 */
export const FILES_SENT_BYTES = 10 * 1024 * 1024;

/**
 * Which files of what Claude is sent go with the call: those of the newest
 * message from the person always, then those of earlier ones, newest first, while
 * all of them together stay within `FILES_SENT_BYTES`. Answers each by where it
 * is: `${message}:${n}`, its message's index in `said` and its place in it.
 */
export function filesToSend(said: readonly SaidMessage[]): Set<string> {
  const sent = new Set<string>();
  let bytes = 0;
  let newest = true;
  for (let at = said.length - 1; at >= 0; at -= 1) {
    const message = said[at]!;
    if (message.role !== 'person') continue;
    const files = message.content.flatMap((part, n) => (part.type === 'file' ? [{ n, size: part.size }] : []));
    for (const { n, size } of files) {
      if (!newest && bytes + size > FILES_SENT_BYTES) continue;
      bytes += size;
      sent.add(`${at}:${n}`);
    }
    newest = false;
  }
  return sent;
}

/**
 * What Claude is sent without the files of earlier messages, each then told by
 * name as one not sent again; `said` itself where it sends none. For a call
 * Claude refused, since a file it will not take, or more pictures than one call
 * takes, would otherwise fail every call while its message is remembered.
 */
export function withoutEarlierFiles<T extends SaidMessage>(said: T[]): T[] {
  // The message the reply answers is the person's last: the results of lookups are the tools'.
  const asked = said.findLastIndex((message) => message.role === 'person');
  let stripped = false;
  const without = said.map((message, at): T => {
    if (at >= asked || !message.content.some((part) => part.type === 'file' && part.data !== undefined)) return message;
    stripped = true;
    const content = message.content.map((part): SaidPart => {
      if (part.type !== 'file' || part.data === undefined) return part;
      const { data: _sent, ...named } = part;
      return { ...named, unsent: 'too-large' };
    });
    return { ...message, content };
  });
  return stripped ? without : said;
}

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

/** A file is counted as Claude reads it, not by its name: `tokensInFile`. */
const sizeOf = (said: readonly SaidMessage[]): number =>
  said.reduce(
    (sum, message) =>
      sum +
      tokensIn(JSON.stringify(message.content.filter((part) => part.type !== 'memory' && part.type !== 'sent' && part.type !== 'file').map(sentOf))) +
      message.content.reduce((files, part) => files + (part.type === 'file' ? tokensInFile(part.contentType, part.size, part.pages) : 0), 0),
    0,
  );

/**
 * A saved reply as the chat is shown it: your words, and Claude's words and
 * lookups in the order they came. What a lookup read stays in Cockpit's store
 * and Claude's request; the chat says only that it was made.
 */
export function shownReply(reply: SavedReply, said: readonly SaidMessage[], changes: readonly SavedChange[] = []): AssistantReply {
  const own = said.filter((message) => message.replyPosition === reply.position);
  const results = new Map(
    own.flatMap((message) => message.content.flatMap((part) => (part.type === 'tool_result' ? [[part.toolUseId, part] as const] : []))),
  );
  const made = new Map(changes.map((change) => [change.toolUseId, change]));
  const parts: AssistantPart[] = [];
  const files: AssistantFile[] = [];
  let asked = '';
  for (const message of own) {
    for (const [at, part] of message.content.entries()) {
      if (part.type === 'text' && message.role === 'person') asked += part.text;
      if (part.type === 'file' && message.role === 'person') files.push({ name: part.name, type: part.contentType, size: part.size });
      if (part.type === 'text' && message.role === 'assistant') parts.push({ kind: 'words', id: `${parts.length}-${at}`, text: part.text });
      const listed = part.type === 'tool_use' ? changes.filter((one) => listOwnerOf(one.toolUseId) === part.id) : [];
      if (part.type === 'tool_use' && listed.length > 0) {
        parts.push(listOf(reply, part.id, listed));
        continue;
      }
      const change = part.type === 'tool_use' ? made.get(part.id) : undefined;
      if (change?.card) {
        // A card is drawn once, where its first change was asked for.
        if (!parts.some((one) => one.kind === 'card')) parts.push(cardOf(reply, changes));
        continue;
      }
      if (change) {
        parts.push({ kind: 'change', id: change.toolUseId, ...change.shown, state: changeStateOf(change.status, reply.status) });
        continue;
      }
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
    ...(files.length > 0 ? { files } : {}),
    parts,
    status: reply.status,
    reason: reply.reason,
    startedAt: reply.startedAt,
    settledAt: reply.settledAt,
  };
}

/**
 * The card of a reply, from the changes it holds: waiting while the reply does,
 * No where its changes were declined, otherwise Yes. A change of a card
 * answered Yes that a deploy cut off before it was begun was not made.
 */
export function cardOf(reply: Pick<SavedReply, 'id' | 'status'>, changes: readonly SavedChange[]): Extract<AssistantPart, { kind: 'card' }> {
  const held = changes.filter((change) => change.card && !isListItem(change));
  return {
    kind: 'card',
    id: reply.id,
    // A card whose reply stopped before it could wait for Yes has its changes declined, as No does.
    answer: reply.status === 'waiting' ? 'waiting' : held.some((change) => change.status === 'declined') ? 'no' : 'yes',
    changes: held.map((change) => ({ id: change.toolUseId, ...change.shown, state: changeStateOf(change.status, reply.status) })),
  };
}

/**
 * The list of proposed Items a reply holds, from its Items as saved. Yes while
 * the reply runs, since a list is only ever drawn as it waits and runs again once
 * Add is pressed; otherwise waiting while any Item waits for Add, which a reply
 * stopped halfway still does; no where every Item was left out or never added.
 */
export function listOf(reply: Pick<SavedReply, 'status'>, id: string, items: readonly SavedChange[]): AssistantListPart {
  const states = items.map((item) => listItemStateOf(item.status, reply.status));
  return {
    kind: 'list',
    id,
    answer: reply.status === 'running' ? 'yes' : states.includes('asked') ? 'waiting' : states.every((state) => state === 'declined') ? 'no' : 'yes',
    items: items.map((item) => ({ id: item.toolUseId, ...item.shown, state: listItemStateOf(item.status, reply.status) })),
  };
}

/** How much one account may spend on the assistant in a UTC day, in dollars at Cockpit's own price list. */
export const ASSISTANT_DOLLARS_PER_DAY = 1;

/** What is kept of the day: the UTC day, as `2026-12-17`, and the dollars spent in it. */
export interface AssistantSpending {
  day: string;
  dollars: number;
}

/**
 * Whether a call estimated to cost `needs` dollars may be made with `spent` gone
 * already today: the day has money left, and no more than what is left is needed.
 * So a reply passes the day's dollar by what a call writes, not by what a large
 * file sent with it reads.
 */
export function affords(spent: number, needs: number): boolean {
  const left = ASSISTANT_DOLLARS_PER_DAY - spent;
  return left > 0 && needs <= left;
}

/** What has been spent in the UTC day `at` falls in. */
export function spentOn(at: string, kept: AssistantSpending | undefined): number {
  return kept?.day === at.slice(0, 10) ? kept.dollars : 0;
}

/** What to keep once `dollars` more are spent at `at`. A call that ends just after midnight counts for the new day. */
export function spentAlso(at: string, dollars: number, kept: AssistantSpending | undefined): AssistantSpending {
  return { day: at.slice(0, 10), dollars: spentOn(at, kept) + dollars };
}
