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

/**
 * A message sent with files ("Assistant: a photo of a whiteboard or a PDF has to
 * be typed over before it can become Items: let the chat take pictures and
 * PDFs", issue 2411): its words may be empty, since a picture can be the whole
 * message. Sent as the `message` field of a form, beside each `file`.
 */
export const assistantMessageWithFilesSchema = assistantMessageSchema.extend({ text: z.string().max(ASSISTANT_MESSAGE_LIMIT) });

/** What can be sent to the assistant: the pictures Claude reads, and PDFs. */
export const ASSISTANT_FILE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'] as const;
export type AssistantFileType = (typeof ASSISTANT_FILE_TYPES)[number];

/** The most bytes the files of one message may hold together, exactly 10 MB included. */
export const ASSISTANT_FILES_BYTES = 10 * 1024 * 1024;

/** The most files one message may hold. */
export const ASSISTANT_FILES_PER_MESSAGE = 20;

/** The largest picture Claude takes: 5 MB once written out as base64, as it is sent. */
export const CLAUDE_PICTURE_BYTES = (5 * 1024 * 1024 * 3) / 4;

/** The longest side, in pixels, of a picture Claude takes. */
export const CLAUDE_PICTURE_SIDE = 8_000;

/** A file of a message, as the message keeps it: never its bytes. */
export const assistantFileSchema = z.object({ name: z.string(), type: z.string(), size: z.number().int() });
export type AssistantFile = z.infer<typeof assistantFileSchema>;

/** Where the chat shows the `n`th file of the message `replyId` answers, behind the sign-in. */
export const assistantFileAddress = (replyId: string, n: number): string => `/v1/assistant/replies/${encodeURIComponent(replyId)}/files/${n}`;

const startsWith = (bytes: Uint8Array, at: number, text: string): boolean => [...text].every((letter, nth) => bytes[at + nth] === letter.charCodeAt(0));

/** What a file is by its first bytes, whatever it is named or says it is: one of the kinds the assistant takes, or null. */
export function kindOfFile(bytes: Uint8Array): AssistantFileType | null {
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, at) => bytes[at] === byte)) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (startsWith(bytes, 0, 'GIF87a') || startsWith(bytes, 0, 'GIF89a')) return 'image/gif';
  if (startsWith(bytes, 0, 'RIFF') && startsWith(bytes, 8, 'WEBP')) return 'image/webp';
  // A PDF may begin with a few bytes before its mark, which readers allow within the first 1,024.
  for (let at = 0; at < Math.min(bytes.length, 1024); at += 1) if (startsWith(bytes, at, '%PDF-')) return 'application/pdf';
  return null;
}

/** A picture's width and height in pixels, read from its header, or null where it cannot be read. */
export function pictureSides(bytes: Uint8Array): { width: number; height: number } | null {
  const at = (n: number) => bytes[n] ?? 0;
  const kind = kindOfFile(bytes);
  if (kind === 'image/png') return bytes.length < 24 ? null : { width: ((at(16) << 24) | (at(17) << 16) | (at(18) << 8) | at(19)) >>> 0, height: ((at(20) << 24) | (at(21) << 16) | (at(22) << 8) | at(23)) >>> 0 };
  if (kind === 'image/gif') return bytes.length < 10 ? null : { width: at(6) | (at(7) << 8), height: at(8) | (at(9) << 8) };
  if (kind === 'image/webp') {
    if (bytes.length < 30) return null;
    if (startsWith(bytes, 12, 'VP8X')) return { width: 1 + (at(24) | (at(25) << 8) | (at(26) << 16)), height: 1 + (at(27) | (at(28) << 8) | (at(29) << 16)) };
    if (startsWith(bytes, 12, 'VP8L')) return { width: 1 + (((at(22) & 0x3f) << 8) | at(21)), height: 1 + (((at(24) & 0x0f) << 10) | (at(23) << 2) | ((at(22) & 0xc0) >> 6)) };
    if (startsWith(bytes, 12, 'VP8 ')) return { width: (at(26) | (at(27) << 8)) & 0x3fff, height: (at(28) | (at(29) << 8)) & 0x3fff };
    return null;
  }
  if (kind === 'image/jpeg') {
    let n = 2;
    while (n + 9 < bytes.length) {
      if (at(n) !== 0xff) return null;
      const marker = at(n + 1);
      // Fill bytes, and markers that stand alone.
      if (marker === 0xff) {
        n += 1;
        continue;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        n += 2;
        continue;
      }
      // A frame's start holds its size: every SOF marker but the three that share its range.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: (at(n + 7) << 8) | at(n + 8), height: (at(n + 5) << 8) | at(n + 6) };
      n += 2 + ((at(n + 2) << 8) | at(n + 3));
    }
    return null;
  }
  return null;
}

/** Bytes as MB, to two places at most, as the chat says them. */
export const megabytes = (bytes: number): string => `${Number((bytes / (1024 * 1024)).toFixed(2)).toLocaleString('en')} MB`;

/**
 * Why these files cannot go with a message, in words for the person, or null
 * where they can. **From what is known before reading them**: each one's type
 * and size. The Worker asks it again with the type the bytes say, and checks a
 * picture's sides.
 */
export function filesRefusal(files: readonly AssistantFile[]): string | null {
  if (files.length > ASSISTANT_FILES_PER_MESSAGE) return `One message takes at most ${ASSISTANT_FILES_PER_MESSAGE} files.`;
  for (const { name, type, size } of files) {
    if (!(ASSISTANT_FILE_TYPES as readonly string[]).includes(type)) return `“${name}” is not a picture or a PDF, so it can't be sent.`;
    if (type.startsWith('image/') && size > CLAUDE_PICTURE_BYTES) return `“${name}” is over ${megabytes(CLAUDE_PICTURE_BYTES)}, the most Claude takes for one picture.`;
  }
  const together = files.reduce((sum, file) => sum + file.size, 0);
  return together > ASSISTANT_FILES_BYTES ? `These files are over ${megabytes(ASSISTANT_FILES_BYTES)} together, the most one message takes.` : null;
}

/** Why a picture is too large for Claude to take, by its sides, or null. */
export function sidesRefusal(name: string, sides: { width: number; height: number }): string | null {
  return Math.max(sides.width, sides.height) > CLAUDE_PICTURE_SIDE
    ? `“${name}” is ${sides.width.toLocaleString('en')} × ${sides.height.toLocaleString('en')} pixels. Claude takes a picture of at most ${CLAUDE_PICTURE_SIDE.toLocaleString('en')} pixels a side.`
    : null;
}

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

/** `waiting` is a reply that ended at a card, which waits for Yes or No. */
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
  /** What it was sent would cost more than a whole day's money to read. */
  'too-long-to-read',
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
/** The most changes one list of changes to the layout holds, as the structure tools take them. */
export const ASSISTANT_LAYOUT_LINES_LIMIT = 200;
/** The most Items one set of cards holds. */
export const ASSISTANT_CARDS_LIMIT = 40;
/** The most bars one chart holds. */
export const ASSISTANT_BARS_LIMIT = 30;

/**
 * Items shown as cards ("Assistant: its answers are only text you then have to
 * look up yourself: show Items as cards and counts as a chart, and take you
 * there", issue 2408). **Ids only**: the tab draws each card from the Item as
 * it is now, so a rename or a dismissal shows, and no Item's name is stored.
 */
const itemsPartSchema = z.object({
  kind: z.literal('items'),
  id: z.string(),
  title: z.string().max(120).nullable(),
  ids: z.array(z.string().max(64)).max(ASSISTANT_CARDS_LIMIT),
});
/** Counts or amounts as a bar chart. */
const chartPartSchema = z.object({
  kind: z.literal('chart'),
  id: z.string(),
  title: z.string().max(120),
  unit: z.string().max(24).nullable(),
  data: z.array(z.object({ label: z.string().max(120), value: z.number().finite() })).max(ASSISTANT_BARS_LIMIT),
});
/**
 * How a change stands ("Assistant: it can talk about your Items but not change
 * them", issue 2409): on a card waiting for Yes (`asked`), begun (`making`),
 * made (`done`), refused, not made because of No or a new message (`declined`),
 * or cut off between being made and its outcome being saved (`unknown`: it may
 * have been made).
 */
export const ASSISTANT_CHANGE_STATES = ['asked', 'making', 'done', 'refused', 'declined', 'unknown'] as const;
export type AssistantChangeState = (typeof ASSISTANT_CHANGE_STATES)[number];

/**
 * An Item the assistant proposes to add, as the list holds it ("Assistant:
 * turning a page of pasted notes into Items means adding them one by one:
 * propose a list you edit before any is added", issue 2410). The title is the
 * change's own; the rest is what the person may edit before Add. `panelId` null
 * is the Inbox.
 */
export const assistantProposalSchema = z.object({
  description: z.string().nullable(),
  nextAction: z.string().nullable(),
  priority: z.enum(['high', 'normal', 'low']).nullable(),
  dueDate: z.string().nullable(),
  workspaceId: z.string().nullable(),
  panelId: z.string().nullable(),
});
export type AssistantProposal = z.infer<typeof assistantProposalSchema>;

/**
 * One change to an Item, **in Cockpit's words, from the Item's own data**, never
 * Claude's: what it is, the Item's title, and each field's value before and
 * after (`to` null where it is cleared; a due date as `YYYY-MM-DD` for the tab
 * to write out). Kept with the reply, so it still reads once the Item is gone.
 */
const changeShape = {
  /** The tool call's id. */
  id: z.string(),
  what: z.enum(['add', 'change', 'delete', 'restore', 'layout']),
  itemId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  title: z.string(),
  fields: z.array(z.object({ field: z.string(), from: z.string().nullable(), to: z.string().nullable() })),
  state: z.enum(ASSISTANT_CHANGE_STATES),
  /** Why it was refused, or what was done instead of what was asked, in words for the person. */
  why: z.string().nullable(),
  /** Set on an Item of a list of proposed Items, which a person edits before it is added. */
  proposal: assistantProposalSchema.optional(),
  /** Set on a list of changes to Workspaces, Dashboards, Panels or a whiteboard (issue 2412): each change, in Cockpit's words. The title names what the list is about. */
  lines: z.array(z.string()).max(ASSISTANT_LAYOUT_LINES_LIMIT).optional(),
};
export const assistantChangeSchema = z.object(changeShape);
export type AssistantChange = z.infer<typeof assistantChangeSchema>;
const changePartSchema = z.object({ kind: z.literal('change'), ...changeShape });
/** Changes held for Yes or No: a delete, a file removed, or past the fifth Item in a reply. Its id is its reply's. */
const cardPartSchema = z.object({
  kind: z.literal('card'),
  id: z.string(),
  answer: z.enum(['waiting', 'yes', 'no']),
  changes: z.array(assistantChangeSchema),
});
/** The most Items one list proposes. */
export const ASSISTANT_LIST_LIMIT = 40;

/**
 * New Items proposed from pasted notes, for the person to edit, untick and add.
 * `answer` is waiting while any Item still waits for Add, then yes once Add was
 * pressed, or no where none was added. Each Item has its own state, so a list
 * added halfway shows which were.
 */
const listPartSchema = z.object({
  kind: z.literal('list'),
  id: z.string(),
  answer: z.enum(['waiting', 'yes', 'no']),
  items: z.array(assistantChangeSchema).max(ASSISTANT_LIST_LIMIT),
});
export const assistantPartSchema = z.discriminatedUnion('kind', [
  wordsPartSchema,
  lookupPartSchema,
  itemsPartSchema,
  chartPartSchema,
  changePartSchema,
  cardPartSchema,
  listPartSchema,
]);
export type AssistantPart = z.infer<typeof assistantPartSchema>;
export type AssistantCardPart = Extract<AssistantPart, { kind: 'card' }>;
export type AssistantListPart = Extract<AssistantPart, { kind: 'list' }>;

/**
 * One Item of a list as the person left it. **Only what a person may edit**, by
 * the id the list gave it: the Worker checks each against the list it saved and
 * takes no row that was not proposed.
 */
export const assistantKeptItemSchema = z.object({
  id: z.string().max(200),
  title: z.string().max(1_000),
  description: z.string().max(100_000).nullable(),
  nextAction: z.string().max(1_000).nullable(),
  priority: z.enum(['high', 'normal', 'low']).nullable(),
  dueDate: z.string().max(10).nullable(),
  panelId: z.string().max(200).nullable(),
});
export type AssistantKeptItem = z.infer<typeof assistantKeptItemSchema>;

/**
 * Yes or No on a card, or Add on a list, which is named by its reply in the
 * address. `items` is what was kept of a list, as it was left; none, or an empty
 * list, is none kept.
 */
export const assistantCardAnswerSchema = z.object({ yes: z.boolean(), items: z.array(assistantKeptItemSchema).max(ASSISTANT_LIST_LIMIT).optional() });
/** A part that is a lookup or a step taken for you, drawn as one line. */
export type AssistantLookupPart = Extract<AssistantPart, { kind: 'lookup' }>;

/**
 * What the tab that sent a message does on the assistant's word: take you
 * somewhere, open an Item, filter the Dashboard or pick rows. **The Worker has
 * checked each exists in this account**; the tab still finds the screen's own
 * rows for itself. A filter's words are the Dashboard filter's own.
 */
export const assistantActSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('go_to'), workspaceId: z.string(), page: z.enum(['workspace', 'inbox', 'items', 'dashboard']), dashboardId: z.string().nullable() }),
  /** `itemId` null closes the open Item. `workspaceId` null for an Item no Workspace has been chosen for, which opens where you are. */
  z.object({ kind: z.literal('open_item'), itemId: z.string().nullable(), workspaceId: z.string().nullable() }),
  z.object({ kind: z.literal('show_on_dashboard'), itemId: z.string(), workspaceId: z.string() }),
  z.object({
    kind: z.literal('filter_dashboard'),
    dashboardId: z.string(),
    workspaceId: z.string(),
    filter: z.object({
      text: z.string(),
      statuses: z.array(z.string()),
      priorities: z.array(z.string()),
      due: z.object({ window: z.string(), orOverdue: z.boolean() }).nullable(),
      waiting: z.boolean(),
    }),
  }),
  z.object({ kind: z.literal('pick_items'), dashboardId: z.string(), workspaceId: z.string(), itemIds: z.array(z.string()) }),
]);
export type AssistantAct = z.infer<typeof assistantActSchema>;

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
  /** The files sent with the message, in order; left out where there are none. Each is shown from `assistantFileAddress`. */
  files: z.array(assistantFileSchema).optional(),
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
  | { type: 'settled'; status: AssistantReplyStatus; reason: AssistantFailure | null; settledAt: string }
  /**
   * Something for the tab to do. **Only the tab that sent the message, or
   * pressed Continue, is given it**, once and live: a tab that follows, rejoins
   * or reloads is never. `id` is the tool call's, so a tab does each once.
   */
  | { type: 'act'; id: string; act: AssistantAct };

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
      // A lookup still running when its reply ended will not finish; a change being made may have been.
      return {
        ...reply,
        parts: reply.parts.map((part) =>
          part.kind === 'lookup' && part.state === 'running'
            ? { ...part, state: 'failed' as const }
            : part.kind === 'change' && part.state === 'making'
              ? { ...part, state: 'unknown' as const }
              : part.kind === 'list'
                ? // Items still waiting for Add stay so: a list added halfway and stopped can be added again.
                  { ...part, items: part.items.map((item) => (item.state === 'making' ? { ...item, state: 'unknown' as const } : item)) }
                : part.kind === 'card'
                  ? {
                      ...part,
                      answer: part.answer === 'waiting' && event.status !== 'waiting' ? ('no' as const) : part.answer,
                      // One still asked when its reply ended anywhere but at the card was never made, as the Worker reads it back.
                      changes: part.changes.map((change) =>
                        change.state === 'making' ? { ...change, state: 'unknown' as const } : change.state === 'asked' && event.status !== 'waiting' ? { ...change, state: 'declined' as const } : change,
                      ),
                    }
                  : part,
        ),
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
