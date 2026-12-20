/**
 * Reading what Gmail answers, and writing the one change Cockpit makes. Pure:
 * every function takes an answer already parsed and says what it holds, so each
 * branch is provable without a mailbox (tests/unit/reading-gmail.test.ts).
 * Every quirk these encode is in the package README.
 */

/** The label a conversation has to carry to become an Item, when the connection follows the label. Fixed, by decision. */
export const COCKPIT_LABEL = 'Cockpit';

/**
 * Gmail's own label for a starred message, which is what Outlook's flag for
 * follow-up sets - the label a connection following the star reads its
 * history by.
 */
export const STARRED = 'STARRED';

/**
 * What marks a conversation: one label's id, or the ids of several - a
 * connection following the label watches `Cockpit` and every label that names
 * a Panel (issue 2209), and a conversation is marked while a message of it
 * carries any.
 */
export type Marks = string | ReadonlySet<string>;

function marksOf(marks: Marks): ReadonlySet<string> {
  return typeof marks === 'string' ? new Set([marks]) : marks;
}

/** Whether a list of label ids holds any of the marks. */
function holdsAny(labels: unknown, marks: ReadonlySet<string>): boolean {
  return Array.isArray(labels) && labels.some((label) => marks.has(label as string));
}

/**
 * Gmail's own labels for mail on its way out: in the bin, or marked spam. A
 * labelled message there keeps the label, and no longer counts as labelled.
 */
export const AWAY: readonly string[] = ['TRASH', 'SPAM'];

/**
 * What a source id starts with when it names one email rather than a
 * conversation. Gmail gives a conversation the id of its first email, so a bare
 * email id would name the Item of a conversation that already exists; no
 * conversation id can start with this.
 */
const EMAIL_PREFIX = 'message:';

/** The source id of the Item one email is brought in as, by star. */
export function emailSourceId(messageId: string): string {
  return `${EMAIL_PREFIX}${messageId}`;
}

/** The email a source id names, or null for the id of a conversation (an Item brought in before there were emails). */
export function emailIdIn(sourceId: string): string | null {
  return sourceId.startsWith(EMAIL_PREFIX) && sourceId.length > EMAIL_PREFIX.length ? sourceId.slice(EMAIL_PREFIX.length) : null;
}

/**
 * The longest a title or a sender may be: the host stores a title as given
 * and caps it here (`TITLE_LENGTH` in the shared contract, which a connector
 * package may not import). A longer one is cut, never refused.
 */
export const TITLE_LENGTH = 200;

/** How long the text of an Item may be: the host's cap on a description. */
const DESCRIPTION_LENGTH = 60_000;

/** What an Item from a conversation with no subject is called - Gmail's own words for it. */
export const NO_SUBJECT = '(no subject)';

/**
 * The id of the mailbox's label called Cockpit, from Gmail's list of labels -
 * or null where there is none. Gmail keeps label names unique whatever their
 * case, so `cockpit` is the same label.
 */
export function cockpitLabelIn(answer: unknown): string | null {
  const labels = (answer as { labels?: unknown } | null)?.labels;
  if (!Array.isArray(labels)) return null;
  for (const label of labels as unknown[]) {
    const { id, name } = (label ?? {}) as Record<string, unknown>;
    if (typeof id === 'string' && typeof name === 'string' && name.toLowerCase() === COCKPIT_LABEL.toLowerCase()) {
      return id;
    }
  }
  return null;
}

/**
 * Gmail's own labels, which are never an Item's names: a label whose id is one
 * of these, or starts `CATEGORY_` (the inbox tabs), is Gmail's and not the
 * person's.
 */
const SYSTEM_LABELS: readonly string[] = [
  'INBOX',
  'UNREAD',
  'IMPORTANT',
  'STARRED',
  'SENT',
  'DRAFT',
  'SPAM',
  'TRASH',
  'CHAT',
];

function isSystemLabel(id: unknown): boolean {
  return typeof id === 'string' && (SYSTEM_LABELS.includes(id) || id.startsWith('CATEGORY_'));
}

/**
 * The names of the labels the person made, by id, from Gmail's list of labels:
 * what a label id on a message is resolved to. Gmail's own labels (`type`
 * `system`) are not in it.
 */
export function userLabelsIn(answer: unknown): Map<string, string> {
  const labels = (answer as { labels?: unknown } | null)?.labels;
  const named = new Map<string, string>();
  for (const label of Array.isArray(labels) ? (labels as unknown[]) : []) {
    const { id, name, type } = (label ?? {}) as Record<string, unknown>;
    if (type === 'user' && typeof id === 'string' && typeof name === 'string' && name && !isSystemLabel(id)) {
      named.set(id, name);
    }
  }
  return named;
}

/**
 * A conversation's names as `threads.get` answers it, whole: the user labels on
 * any of its messages, in the order first met, the mark the connection follows
 * left out. A label id the list does not hold (deleted since) names nothing.
 */
export function namesOf(answer: unknown, userLabels: ReadonlyMap<string, string>, markId: string | null): string[] {
  const { messages } = (answer ?? {}) as { messages?: unknown };
  const names: string[] = [];
  for (const message of Array.isArray(messages) ? (messages as GmailMessage[]) : []) {
    addNamesOf(message, userLabels, markId, names);
  }
  return names;
}

function addNamesOf(
  message: GmailMessage | null | undefined,
  userLabels: ReadonlyMap<string, string>,
  markId: string | null,
  names: string[],
): void {
  for (const id of Array.isArray(message?.labelIds) ? (message.labelIds as unknown[]) : []) {
    const name = typeof id === 'string' && id !== markId ? userLabels.get(id) : undefined;
    if (name !== undefined && !names.includes(name)) names.push(name);
  }
}

/** One page of Gmail's marked emails: each one's id and its conversation's, and where the next page starts. */
export function emailPage(answer: unknown): { emails: { id: string; threadId: string }[]; nextPageToken: string | null } {
  const { messages, nextPageToken } = (answer ?? {}) as Record<string, unknown>;
  const emails: { id: string; threadId: string }[] = [];
  for (const one of Array.isArray(messages) ? (messages as unknown[]) : []) {
    const { id, threadId } = (one ?? {}) as { id?: unknown; threadId?: unknown };
    if (typeof id === 'string' && id && typeof threadId === 'string' && threadId) emails.push({ id, threadId });
  }
  return { emails, nextPageToken: typeof nextPageToken === 'string' && nextPageToken ? nextPageToken : null };
}

/** One page of Gmail's marked conversations: their ids, and where the next page starts. */
export function conversationPage(answer: unknown): { threadIds: string[]; nextPageToken: string | null } {
  const { threads, nextPageToken } = (answer ?? {}) as Record<string, unknown>;
  const threadIds = Array.isArray(threads)
    ? (threads as unknown[])
        .map((thread) => (thread as { id?: unknown } | null)?.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  return { threadIds, nextPageToken: typeof nextPageToken === 'string' && nextPageToken ? nextPageToken : null };
}

/** One page of what changed in a mailbox since a history position. */
export interface HistoryPage {
  /** The conversations that gained the mark on this page, and kept it to its end - oldest first. */
  readonly gained: string[];
  /**
   * Every conversation whose mark this page may have put on or taken off -
   * the mark added or removed, a marked message trashed, untrashed or deleted
   * for good - oldest first. Only a read of the conversation says which, since
   * the mark belongs to each message and the page sees some.
   */
  readonly changed: string[];
  /**
   * Every conversation on this page that had a label other than the mark and
   * Gmail's own added or taken off a message, so its names may have changed:
   * reported again once the conversation is read.
   */
  readonly relabelled: string[];
  readonly nextPageToken: string | null;
  /** The mailbox's position as of this answer: where the next read starts from once every page is done. */
  readonly historyId: string | null;
}

interface HistoryEntry {
  message?: { id?: unknown; threadId?: unknown; labelIds?: unknown } | null;
  labelIds?: unknown;
}

/** What a history page says, keyed by conversation or by email: each key mapped to the conversation it is in. */
interface Scanned {
  readonly gained: Map<string, string>;
  readonly changed: Map<string, string>;
  readonly relabelled: Map<string, string>;
  readonly nextPageToken: string | null;
  readonly historyId: string | null;
}

/**
 * Which records of a history page read without a label filter concern the
 * mark: a label change on a message that carries the mark or moves it, and a
 * deletion, which says no labels, in a conversation an Item follows. Absent for
 * a page Gmail already filtered by the mark, where every record does.
 */
type Concerns = (threadId: string, messageLabels: unknown, moved: unknown, deleted: boolean) => boolean;

function scanHistory(answer: unknown, marks: ReadonlySet<string>, by: 'conversation' | 'email', concerns?: Concerns): Scanned {
  const { history, nextPageToken, historyId } = (answer ?? {}) as Record<string, unknown>;
  const gained = new Map<string, string>();
  const changed = new Map<string, string>();
  const relabelled = new Map<string, string>();
  const namesMoved = (labels: unknown) =>
    Array.isArray(labels) && labels.some((label) => !marks.has(label as string) && !isSystemLabel(label));
  const carries = (labels: unknown) => holdsAny(labels, marks);
  const movesAway = (labels: unknown) =>
    Array.isArray(labels) && labels.some((label) => marks.has(label as string) || AWAY.includes(label as string));
  /** What an entry is about: its conversation's id, or its email's - and the conversation either way. */
  const subjectOf = (entry: HistoryEntry): { key: string; threadId: string } | null => {
    const { id, threadId } = entry?.message ?? {};
    if (typeof threadId !== 'string' || !threadId) return null;
    if (by === 'conversation') return { key: threadId, threadId };
    return typeof id === 'string' && id ? { key: id, threadId } : null;
  };
  for (const record of Array.isArray(history) ? (history as Record<string, unknown>[]) : []) {
    const entries = (key: string) => (Array.isArray(record?.[key]) ? (record[key] as HistoryEntry[]) : []);
    for (const added of entries('messagesAdded')) {
      const subject = subjectOf(added);
      if (subject && carries(added.message?.labelIds)) {
        gained.set(subject.key, subject.threadId);
        changed.set(subject.key, subject.threadId);
      }
    }
    const concerned = (entry: HistoryEntry, subject: { threadId: string }, deleted = false) =>
      !concerns || concerns(subject.threadId, entry.message?.labelIds, entry.labelIds, deleted);
    for (const added of entries('labelsAdded')) {
      const subject = subjectOf(added);
      if (!subject || !concerned(added, subject)) continue;
      if (carries(added.labelIds)) gained.set(subject.key, subject.threadId);
      if (movesAway(added.labelIds)) changed.set(subject.key, subject.threadId);
      if (namesMoved(added.labelIds)) relabelled.set(subject.key, subject.threadId);
    }
    for (const removed of entries('labelsRemoved')) {
      const subject = subjectOf(removed);
      if (!subject || !concerned(removed, subject)) continue;
      // Taken off again within the page is nothing new - unless the message
      // still carries another watched mark, which it may have gained meanwhile.
      const labels = removed.message?.labelIds;
      if (carries(removed.labelIds) && !(Array.isArray(labels) && holdsAny(labels, marks))) gained.delete(subject.key);
      if (movesAway(removed.labelIds)) changed.set(subject.key, subject.threadId);
      if (namesMoved(removed.labelIds)) relabelled.set(subject.key, subject.threadId);
    }
    for (const deleted of entries('messagesDeleted')) {
      const subject = subjectOf(deleted);
      if (subject && concerned(deleted, subject, true)) changed.set(subject.key, subject.threadId);
    }
  }
  return {
    gained,
    changed,
    relabelled,
    nextPageToken: typeof nextPageToken === 'string' && nextPageToken ? nextPageToken : null,
    historyId: typeof historyId === 'string' || typeof historyId === 'number' ? String(historyId) : null,
  };
}

/** The ids of the person's labels a history page says were put on a message, or that a message arrived with. */
export function labelsPutOn(answer: unknown): ReadonlySet<string> {
  const { history } = (answer ?? {}) as Record<string, unknown>;
  const ids = new Set<string>();
  for (const record of Array.isArray(history) ? (history as Record<string, unknown>[]) : []) {
    const entries = (key: string) => (Array.isArray(record?.[key]) ? (record[key] as HistoryEntry[]) : []);
    const named = [...entries('labelsAdded').map((one) => one?.labelIds), ...entries('messagesAdded').map((one) => one?.message?.labelIds)];
    for (const id of named.flatMap((labels) => (Array.isArray(labels) ? (labels as unknown[]) : []))) {
      if (typeof id === 'string' && !isSystemLabel(id)) ids.add(id);
    }
  }
  return ids;
}

/**
 * One page of `users.history.list`, read for the conversations that gained the
 * mark: a label added to a message, or a message arriving already marked - by
 * hand or by a filter.
 *
 * **A reply changes nothing**, since labels belong to messages and a reply
 * arrives without the one its conversation carries; a reply that does arrive
 * marked names a conversation the host finds already known. A mark added and
 * taken off again within the page is nothing new.
 *
 * **And for the conversations it may have closed or reopened**: the mark taken
 * off or put back, a marked message moved to or out of the bin or spam, or
 * deleted for good - each read by the caller to see where it now stands.
 */
export function historyPage(answer: unknown, markId: Marks): HistoryPage {
  const marks = marksOf(markId);
  // Read without a label filter, since Gmail filters by one label only: the
  // records of a message that carries a mark or moves one concern the
  // connection, and a deletion, which says no labels, may be a marked
  // conversation's.
  const page = scanHistory(
    answer,
    marks,
    'conversation',
    (_threadId, messageLabels, moved, deleted) => deleted || holdsAny(messageLabels, marks) || holdsAny(moved, marks),
  );
  return {
    gained: [...page.gained.keys()],
    changed: [...page.changed.keys()],
    relabelled: [...page.relabelled.keys()],
    nextPageToken: page.nextPageToken,
    historyId: page.historyId,
  };
}

/** What one history page says happened to the emails of one conversation. */
export interface EmailChanges {
  readonly threadId: string;
  /** The emails that gained the mark on the page and kept it to its end. */
  readonly gained: readonly string[];
  /** The emails whose mark may have come off or gone back: read to see where each now stands. */
  readonly changed: readonly string[];
  /** The emails that had a label other than the mark and Gmail's own added or taken off. */
  readonly relabelled: readonly string[];
}

/** One page of what changed in a mailbox since a history position, email by email and grouped by conversation. */
export interface EmailHistoryPage {
  /** Every conversation with an email named on the page, in the order first met: one read of each answers for all its emails. */
  readonly conversations: EmailChanges[];
  readonly nextPageToken: string | null;
  readonly historyId: string | null;
}

/**
 * One page of `users.history.list`, read as `historyPage` reads it but by email,
 * since a star belongs to one email: an email that gained the star, one whose
 * star may have come off or gone back, one relabelled - and, so that one read
 * of a conversation answers for them all, grouped by the conversation each is in.
 */
export function emailHistoryPage(
  answer: unknown,
  markId: Marks,
  followed?: ReadonlySet<string>,
): EmailHistoryPage {
  const marks = marksOf(markId);
  // Read without a label filter where `followed` is given, since a reply in a
  // followed conversation arrives without the star: only the records that
  // concern the star are about this connection - a label change on a starred
  // message or of the star itself, and a deletion in a followed conversation,
  // which says no labels and may be its starred email's. A label change on
  // another of its messages is not: read, it would close an Item reopened in
  // Cockpit, whose star is not put back.
  const holds = (labels: unknown) => holdsAny(labels, marks);
  const page = scanHistory(
    answer,
    marks,
    'email',
    followed &&
      ((threadId, messageLabels, moved, deleted) =>
        holds(messageLabels) || holds(moved) || (deleted && followed.has(threadId))),
  );
  const groups = new Map<string, { gained: string[]; changed: string[]; relabelled: string[] }>();
  const group = (threadId: string) => {
    let held = groups.get(threadId);
    if (!held) groups.set(threadId, (held = { gained: [], changed: [], relabelled: [] }));
    return held;
  };
  // Met in the order a conversation's emails are first named, whichever kind of change names them.
  for (const [kind, emails] of [['changed', page.changed], ['gained', page.gained], ['relabelled', page.relabelled]] as const) {
    for (const [emailId, threadId] of emails) group(threadId)[kind].push(emailId);
  }
  return {
    conversations: [...groups].map(([threadId, one]) => ({ threadId, ...one })),
    nextPageToken: page.nextPageToken,
    historyId: page.historyId,
  };
}

/**
 * Whether a conversation, as `threads.get` answers it, still has a message
 * carrying the mark - and not in the bin or spam, which Gmail's own listing of
 * marked conversations leaves out too.
 */
export function stillMarked(answer: unknown, markId: Marks): boolean {
  const marks = marksOf(markId);
  const { messages } = (answer ?? {}) as { messages?: unknown };
  return (
    Array.isArray(messages) &&
    (messages as GmailMessage[]).some(
      (message) =>
        Array.isArray(message?.labelIds) &&
        holdsAny(message.labelIds, marks) &&
        !message.labelIds.some((label) => AWAY.includes(label as string)),
    )
  );
}

/**
 * The marks a conversation, as `threads.get` answers it, carries now outside
 * the bin and spam, among those watched: what *Done* takes off, so the
 * conversation is no longer marked (issue 2209).
 */
export function marksOn(answer: unknown, markId: Marks): string[] {
  const marks = marksOf(markId);
  const { messages } = (answer ?? {}) as { messages?: unknown };
  const held: string[] = [];
  for (const message of Array.isArray(messages) ? (messages as GmailMessage[]) : []) {
    if (!Array.isArray(message?.labelIds) || message.labelIds.some((label) => AWAY.includes(label as string))) continue;
    for (const label of message.labelIds as unknown[]) {
      if (typeof label === 'string' && marks.has(label) && !held.includes(label)) held.push(label);
    }
  }
  return held;
}

/**
 * What Gmail refusing a label change with an error other than 401 or 404
 * means for it: `later` where Gmail is only holding the mailbox back - 408,
 * 429, a 403 for a rate limit, and any 5xx - and `never` for any other, which
 * asking again will not change. A `never` is given up on rather than retried,
 * so one conversation Gmail will not relabel cannot hold up the rest.
 */
export function labelChangeRefusal(status: number, answer: unknown): 'later' | 'never' {
  if (status >= 500 || status === 408 || status === 429) return 'later';
  if (status !== 403) return 'never';
  const errors = (answer as { error?: { errors?: { reason?: unknown }[] } } | null)?.error?.errors;
  const rateLimited = Array.isArray(errors) && errors.some((one) => RATE_LIMITS.has(String(one?.reason)));
  return rateLimited ? 'later' : 'never';
}

/** The reasons Gmail gives a 403 that only means "not so fast". */
const RATE_LIMITS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded', 'quotaExceeded']);

/** The change to one conversation's labels that puts the mark on or takes it off - and touches no other. */
export function labelChange(markId: string, wanted: boolean): { addLabelIds: string[] } | { removeLabelIds: string[] } {
  return labelsChange([markId], wanted);
}

/** The change that puts several marks on one conversation, or takes them all off, and touches no other label. */
export function labelsChange(markIds: readonly string[], wanted: boolean): { addLabelIds: string[] } | { removeLabelIds: string[] } {
  return wanted ? { addLabelIds: [...markIds] } : { removeLabelIds: [...markIds] };
}

/** What a conversation brings in as its Item. */
export interface GmailConversation {
  readonly threadId: string;
  /** The subject, or what says there is none. */
  readonly title: string;
  /** The plain text of the most recent marked message - never empty, the subject standing in where it is. */
  readonly text: string;
  /** Whether the message had no words of its own, so `text` is only the subject standing in. */
  readonly titleIsAll: boolean;
  /** Who sent that message: the name in its From, or the address where it gives none. */
  readonly sender: string | null;
  /** Where Gmail shows the conversation, in the connected mailbox. */
  readonly link: string;
  /** When that message arrived. */
  readonly sentAt: string | null;
}

export interface GmailPart {
  mimeType?: unknown;
  headers?: unknown;
  body?: { data?: unknown } | null;
  parts?: unknown;
}

export interface GmailMessage {
  id?: unknown;
  threadId?: unknown;
  labelIds?: unknown;
  internalDate?: unknown;
  payload?: GmailPart | null;
}

/**
 * A conversation as Gmail's `threads.get` answers it, made into what its Item
 * says - or null for an answer with no message in it.
 *
 * **The most recent message carrying the mark** is the one read, since marking
 * a conversation marks the messages it holds then, and a reply after it does
 * not carry the label; the last message stands in where none does. Its text is
 * the plain-text part, or the HTML one with the tags taken out where that is
 * all there is.
 */
export function conversationFrom(answer: unknown, markId: Marks, mailboxAddress: string): GmailConversation | null {
  const marks = marksOf(markId);
  const { id, messages } = (answer ?? {}) as { id?: unknown; messages?: unknown };
  if (typeof id !== 'string' || !id || !Array.isArray(messages) || messages.length === 0) return null;
  const all = messages as GmailMessage[];
  const marked = all.filter((message) => holdsAny(message?.labelIds, marks));
  const message = (marked.length > 0 ? marked : all).reduce((latest, one) =>
    sentAt(one) >= sentAt(latest) ? one : latest,
  );

  return { threadId: id, ...describe(message, id, mailboxAddress) };
}

/** Whether an email, as `threads.get` carries it, has the mark outside the bin and spam. */
export function emailMarked(message: unknown, markId: Marks): boolean {
  const { labelIds } = (message ?? {}) as GmailMessage;
  return holdsAny(labelIds, marksOf(markId)) && !(labelIds as unknown[]).some((label) => AWAY.includes(label as string));
}

/** The email of a conversation, as `threads.get` answers it, with this id - or null where the conversation holds none. */
export function emailIn(answer: unknown, emailId: string): unknown {
  const { messages } = (answer ?? {}) as { messages?: unknown };
  return (Array.isArray(messages) ? (messages as { id?: unknown }[]) : []).find((one) => one?.id === emailId) ?? null;
}

/**
 * The title, text, sender, link and time of one message. The link names the
 * message itself, `linkId` standing in where it has no id: a conversation's id
 * is its first message's, which Gmail opens with conversation view off.
 */
function describe(message: GmailMessage, linkId: string, mailboxAddress: string) {
  const subject = oneLine(headerOf(message.payload, 'Subject') ?? '');
  const title = cutTo(subject, TITLE_LENGTH) || NO_SUBJECT;
  // The mail app's own lines go before the cut, so one past the limit never survives it.
  const words = cutTo(withoutPhoneSignature(textOf(message.payload)).trim(), DESCRIPTION_LENGTH);
  const at = sentAt(message);
  return {
    title,
    text: words || title,
    titleIsAll: !words,
    sender: senderIn(headerOf(message.payload, 'From')),
    link: conversationLink(typeof message.id === 'string' && message.id ? message.id : linkId, mailboxAddress),
    sentAt: at > 0 ? new Date(at).toISOString() : null,
  };
}

export function sentAt(message: GmailMessage): number {
  const at = Number(message?.internalDate);
  return Number.isFinite(at) ? at : 0;
}

export function headerOf(part: GmailPart | null | undefined, name: string): string | null {
  if (!Array.isArray(part?.headers)) return null;
  for (const header of part.headers as unknown[]) {
    const { name: called, value } = (header ?? {}) as Record<string, unknown>;
    if (typeof called === 'string' && called.toLowerCase() === name.toLowerCase() && typeof value === 'string') {
      return value;
    }
  }
  return null;
}

/**
 * Who a From header names: `Anna Peeters <anna@example.com>` is Anna Peeters,
 * a bare address is itself, and quotes around a name are not part of it.
 */
export function senderIn(from: string | null): string | null {
  if (!from) return null;
  const named = /^\s*(.*?)\s*<([^>]*)>\s*$/.exec(from);
  const name = named ? named[1]!.replace(/^"(.*)"$/, '$1').trim() : '';
  const who = oneLine(name || (named ? named[2]! : from));
  return who ? cutTo(who, TITLE_LENGTH) : null;
}

/** The message's text: its first plain-text part, else its first HTML part with the tags taken out. */
export function textOf(payload: GmailPart | null | undefined): string {
  const plain = firstPart(payload, 'text/plain');
  if (plain !== null) return plain.replace(/\r\n?/g, '\n');
  const html = firstPart(payload, 'text/html');
  return html === null ? '' : plainTextOf(html);
}

/** The message's first plain-text part and its first HTML part, each as it was written and null where there is none. */
export function bodyParts(payload: GmailPart | null | undefined): { html: string | null; text: string | null } {
  return { html: firstPart(payload, 'text/html'), text: firstPart(payload, 'text/plain') };
}

function firstPart(part: GmailPart | null | undefined, mimeType: string): string | null {
  if (!part) return null;
  if (typeof part.mimeType === 'string' && part.mimeType.toLowerCase() === mimeType && typeof part.body?.data === 'string') {
    return decodedBody(part.body.data);
  }
  if (!Array.isArray(part.parts)) return null;
  for (const child of part.parts as GmailPart[]) {
    const found = firstPart(child, mimeType);
    if (found !== null) return found;
  }
  return null;
}

/**
 * A body as Gmail sends it: UTF-8, base64 in its URL-safe alphabet - or
 * nothing where it cannot be read, so one malformed message is brought in
 * under its subject rather than stopping every conversation after it.
 */
export function decodedBody(data: string): string {
  const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return '';
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * HTML as the words it shows: what is not shown (styles, scripts, comments)
 * goes, the breaks between blocks become line breaks, every other tag goes,
 * and the commonest entities are read back into what they stand for.
 */
export function plainTextOf(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, entity: string) => {
      if (entity[0] === '#') {
        const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES[entity.toLowerCase()] ?? whole;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Gmail's label on every message sent from the mailbox, whatever address it was
 * sent as: what makes a message yours ("A Gmail starred conversation is one
 * Item whose status follows who wrote last", issue 1705, whose design counts
 * a message sent from this mailbox as yours rather than one From this address).
 */
export const SENT = 'SENT';

/** Gmail's label on a message not yet sent, which is no turn of anybody's. */
export const DRAFT = 'DRAFT';

/** How much of a message's text a turn carries: the first lines, which the row shows on hover. */
export const EXCERPT_LENGTH = 280;

/**
 * The messages a history page says were added to a conversation an Item
 * follows, in the order the page names them, each once: the turns to read. A
 * draft is not one, nor is a message arriving in the bin or spam. **A draft
 * sent where it stands** - the Draft label taken off, or Sent put on, the same
 * message - is one too, since a draft that keeps its id when sent leaves no
 * added message behind; reading it again says whether it was really sent.
 */
export function addedToFollowed(answer: unknown, followed: ReadonlySet<string>): { id: string; threadId: string }[] {
  return addedWhere(answer, (threadId) => followed.has(threadId));
}

/** As `addedToFollowed`, for the conversations `wanted` says yes to: every one for the mail of a sender to be looked at. */
export function addedWhere(answer: unknown, wanted: (threadId: string) => boolean): { id: string; threadId: string }[] {
  const { history } = (answer ?? {}) as { history?: unknown };
  const added = new Map<string, string>();
  const has = (labels: unknown, label: string) => Array.isArray(labels) && labels.includes(label);
  for (const record of Array.isArray(history) ? (history as Record<string, unknown>[]) : []) {
    const entries = (key: string) => (Array.isArray(record?.[key]) ? (record[key] as HistoryEntry[]) : []);
    const candidates = [
      ...entries('messagesAdded'),
      ...entries('labelsAdded').filter((entry) => has(entry?.labelIds, SENT)),
      ...entries('labelsRemoved').filter((entry) => has(entry?.labelIds, DRAFT)),
    ];
    for (const entry of candidates) {
      const { id, threadId, labelIds } = entry?.message ?? {};
      if (typeof id !== 'string' || !id || typeof threadId !== 'string' || !wanted(threadId)) continue;
      const labels = Array.isArray(labelIds) ? labelIds : [];
      if (labels.includes(DRAFT) || labels.some((label) => AWAY.includes(label as string))) continue;
      if (!added.has(id)) added.set(id, threadId);
    }
  }
  return [...added].map(([id, threadId]) => ({ id, threadId }));
}

/** One message as a turn of its conversation: who sent it, when, and its first lines. */
export interface GmailTurn {
  readonly by: 'you' | 'them';
  readonly from: string | null;
  readonly at: string;
  readonly excerpt: string;
  /** The Subject header on one line, cut as a title is; absent where it has none (issue 1926). */
  readonly subject?: string;
}

/**
 * A message as `users.messages.get` with `format=full` answers it, read as a
 * turn - or null for one that is gone, a draft, or in the bin or spam. **Sent
 * from this mailbox is yours**: Gmail's Sent label, not the From address, so a
 * send-as alias is still you.
 */
export function turnFrom(message: unknown): GmailTurn | null {
  const held = (message ?? null) as GmailMessage | null;
  if (!held || !Array.isArray(held.labelIds)) return null;
  const labels = held.labelIds as unknown[];
  if (labels.includes(DRAFT) || labels.some((label) => AWAY.includes(label as string))) return null;
  const at = sentAt(held);
  if (at <= 0) return null;
  const subject = cutTo(oneLine(headerOf(held.payload, 'Subject') ?? ''), TITLE_LENGTH);
  return {
    by: labels.includes(SENT) ? 'you' : 'them',
    from: senderIn(headerOf(held.payload, 'From')),
    at: new Date(at).toISOString(),
    excerpt: excerptOf(held),
    ...(subject ? { subject } : {}),
  };
}

/** A conversation as an Item following it reads it: where it is, and where it stands. */
export interface GmailConversationRead {
  readonly id: string;
  readonly link: string;
  readonly latest: GmailTurn;
  readonly messageCount: number;
  readonly startedAt: string;
  readonly withWhom: string | null;
  /** Everyone on it but you, by address (`othersOn`); absent for a LinkedIn conversation, which says none. */
  readonly addresses?: readonly string[];
}

/**
 * The headers that name who is on a message. Bcc is left out: Gmail shows it
 * only on a message you sent, where it names people the others never saw.
 */
const PEOPLE_HEADERS = ['From', 'To', 'Cc'] as const;

/** An email address's shape: something, one `@`, and a domain with a dot in it, with no space, bracket, quote or separator. */
const ADDRESS = /^[^\s@<>()[\]",;:\\]+@[^\s@<>()[\]",;:\\]+\.[^\s@<>()[\]",;:\\.][^\s@<>()[\]",;:\\]*$/;

/**
 * The addresses one From, To or Cc header names, lower-case, each once:
 * `Anna Peeters <anna@example.com>` is anna@example.com, a bare address is
 * itself, and a group (`Team: a@x.com, b@x.com;`) is its members. A quoted
 * display name or a comment is never read as an address, even one that looks
 * like it, and a part that is not an address's shape (`undisclosed-recipients:;`)
 * names nobody.
 */
export function addressesIn(header: string | null): string[] {
  if (!header) return [];
  const bare = header.replace(/"(?:[^"\\]|\\.)*"/g, ' ').replace(/\([^()]*\)/g, ' ');
  const found: string[] = [];
  for (const piece of bare.split(/[,;]/)) {
    const bracketed = /<([^<>]*)>/.exec(piece);
    // A group's name ends at its colon: what follows is its first member.
    const candidate = (bracketed ? bracketed[1]! : piece.slice(piece.lastIndexOf(':') + 1)).trim().toLowerCase();
    if (ADDRESS.test(candidate) && !found.includes(candidate)) found.push(candidate);
  }
  return found;
}

/**
 * Everyone on these messages but you, by address, in the order first named,
 * each once ("Inbox filing suggestions: a Gmail email's addresses are dropped
 * when it is brought in…", issue 2168): who wrote each, and whom it went to.
 * **Yours** is the mailbox's own address, the From of every message sent from
 * this mailbox (Gmail's Sent label) among these, and `sendsFrom`, the ones the
 * connection saw earlier, so a send-as alias is left out even on a single
 * received message (`sentFromIn`).
 */
export function othersOn(read: readonly unknown[], mailboxAddress: string, sendsFrom: readonly string[] = []): string[] {
  const messages = read as readonly (GmailMessage | null | undefined)[];
  const yours = new Set([mailboxAddress.trim().toLowerCase(), ...sendsFrom, ...sentFromIn(read)]);
  const others: string[] = [];
  for (const message of messages) {
    for (const name of PEOPLE_HEADERS) {
      for (const address of addressesIn(headerOf(message?.payload, name))) {
        if (!yours.has(address) && !others.includes(address)) others.push(address);
      }
    }
  }
  return others;
}

/** The From addresses of the messages among these sent from this mailbox (Gmail's Sent label): yours, a send-as alias included. */
export function sentFromIn(read: readonly unknown[]): string[] {
  const found: string[] = [];
  for (const message of read as readonly (GmailMessage | null | undefined)[]) {
    if (!Array.isArray(message?.labelIds) || !message.labelIds.includes(SENT)) continue;
    for (const address of addressesIn(headerOf(message.payload, 'From'))) if (!found.includes(address)) found.push(address);
  }
  return found;
}

/**
 * A conversation as `threads.get` with `format=full` answers it, read as the
 * Item following it holds it: its messages that are turns, oldest first, the
 * latest of them, how many there are and since when, and who it is with - the
 * latest sender who is not this mailbox, else whom its first message was sent
 * to. Null for one with no message that is a turn.
 */
export function conversationReadOf(answer: unknown, mailboxAddress: string, sendsFrom: readonly string[] = []): GmailConversationRead | null {
  const { id, messages } = (answer ?? {}) as { id?: unknown; messages?: unknown };
  if (typeof id !== 'string' || !id || !Array.isArray(messages)) return null;
  const turns = (messages as GmailMessage[])
    .map((message) => ({ message, turn: turnFrom(message) }))
    .filter((one): one is { message: GmailMessage; turn: GmailTurn } => one.turn !== null)
    .sort((a, b) => sentAt(a.message) - sentAt(b.message));
  if (turns.length === 0) return null;
  const { message: latestMessage, turn: latest } = turns[turns.length - 1]!;
  const theirs = [...turns].reverse().find((one) => one.turn.by === 'them');
  return {
    id,
    // The latest message's own id: the conversation's is its first message's,
    // which Gmail opens with conversation view off.
    link: conversationLink(typeof latestMessage.id === 'string' && latestMessage.id ? latestMessage.id : id, mailboxAddress),
    latest,
    messageCount: turns.length,
    startedAt: turns[0]!.turn.at,
    withWhom: theirs ? theirs.turn.from : senderIn(firstRecipientIn(headerOf(turns[0]!.message.payload, 'To'))),
    addresses: othersOn(
      turns.map((one) => one.message),
      mailboxAddress,
      sendsFrom,
    ),
  };
}

/** The first of the addresses a To header lists, a comma inside quotes or angle brackets kept. */
function firstRecipientIn(to: string | null): string | null {
  if (!to) return null;
  return /^(?:"[^"]*"|<[^>]*>|[^,])*/.exec(to)![0].trim() || null;
}

/**
 * Where Gmail shows one email in the connected mailbox, and with conversation
 * view on, the conversation it is in. Given an email's id, never a
 * conversation's: that is its first email's, which is what Gmail opens with
 * conversation view off.
 */
export function conversationLink(id: string, mailboxAddress: string): string {
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(mailboxAddress)}#all/${encodeURIComponent(id)}`;
}

/** A message's first lines, on one line, as long as a turn carries: what it adds, the earlier email it quotes left out. */
function excerptOf(message: GmailMessage): string {
  return cutTo(oneLine(withoutQuotedText(textOf(message.payload))), EXCERPT_LENGTH);
}

/**
 * Where an earlier email quoted below a reply starts: a line of underscores
 * (Outlook's separator), a `From:`/`Van:` header followed by its
 * `Sent:`/`Verzonden:`, Gmail's own `On … wrote:` / `Op … schreef …:`, or a
 * line starting `>`. Each holds in text still on its lines and in text already
 * on one, but the `>` line, which only a line can start.
 */
const QUOTE_STARTS: readonly RegExp[] = [
  /_{10,}/,
  /\b(?:From|Van):[\s\S]{0,300}?\b(?:Sent|Verzonden):/,
  /\bOn\s[\s\S]{1,200}?\swrote:/,
  /\bOp\s[\s\S]{1,200}?\sschreef\s[\s\S]{0,100}?:/,
  /^[ \t]*>/m,
];

/**
 * A message's text up to where it quotes an earlier email (`QUOTE_STARTS`) -
 * what the message itself adds. A message that is nothing but a quote is kept
 * whole, so the row still says something.
 */
export function withoutQuotedText(text: string): string {
  let at = text.length;
  for (const start of QUOTE_STARTS) {
    const found = start.exec(text);
    if (found && found.index < at) at = found.index;
  }
  return text.slice(0, at).trim() || text;
}

/**
 * The lines a phone's mail app adds to a message: "Sent from my iPhone",
 * "Verstuurd vanaf mijn iPad", "Sent from my Samsung Galaxy smartphone.",
 * "Verzonden vanaf Outlook voor Android" and Outlook's "Get Outlook for
 * Android" - each with the aka.ms link it carries, as plain text, as `<link>`
 * or as a Markdown link. A whole line only: the same words inside a sentence are
 * somebody's own. Kept equal to the other mail connector's copy by the shared
 * list in `packages/connectors/phone-signatures.json`, which both connectors'
 * tests run.
 *
 * **Matched on the trimmed line, and never on a long one**: the pieces between
 * the phrase and the link do not overlap, so a line cannot make the match
 * backtrack, and a line over `LONGEST_SIGNATURE_LINE` is somebody's own anyway.
 */
const APP_LINK = String.raw`(?:\[[^\]]*\]\(\s*<?https?://aka\.ms/[^\s)>]*>?\s*\)|<?https?://aka\.ms/[^\s>]*>?)`;
const FROM_MY = String.raw`(?:sent from my|verzonden vanaf mijn|verstuurd vanaf mijn)`;
const SIGNATURE_PHRASE = String.raw`(?:(?:verzonden vanaf|verstuurd vanaf|sent from) outlook (?:voor|for) (?:android|ios)|(?:get|download) outlook (?:voor|for) (?:android|ios)|haal outlook voor (?:android|ios) op|${FROM_MY} (?:iphone|ipad)|${FROM_MY} (?:samsung )?galaxy(?:[ -]smartphone)?)`;
const SIGNATURE_LINE = new RegExp(String.raw`^${SIGNATURE_PHRASE}[\s:.]*(?:${APP_LINK})?$`, 'i');
const LINK_LINE = new RegExp(String.raw`^${APP_LINK}$`, 'i');
const LONGEST_SIGNATURE_LINE = 200;

/**
 * A message's text without the lines a phone's mail app adds (`SIGNATURE_LINE`),
 * and the line of link a signature leaves under it. Whatever else the message
 * holds - its words, a forwarded or quoted email - is kept as it was: a text
 * with no such line comes back unchanged, and one with a removed line has the
 * gap it left closed up to one blank line.
 */
export function withoutPhoneSignature(text: string): string {
  let afterSignature = false;
  let removed = false;
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    const bare = line.trim();
    if (bare.length <= LONGEST_SIGNATURE_LINE && (SIGNATURE_LINE.test(bare) || (afterSignature && LINK_LINE.test(bare)))) {
      afterSignature = true;
      removed = true;
      continue;
    }
    if (bare !== '') afterSignature = false;
    kept.push(line);
  }
  return removed ? kept.join('\n').replace(/\n{3,}/g, '\n\n').trim() : text;
}

export function oneLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
}

/**
 * The first `limit` characters, without splitting one in half: a character
 * outside the BMP is two code units, and a cut between them leaves a lone
 * surrogate that renders as a replacement box.
 */
export function cutTo(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const lead = text.charCodeAt(limit - 1);
  return text.slice(0, lead >= 0xd800 && lead <= 0xdbff ? limit - 1 : limit);
}
