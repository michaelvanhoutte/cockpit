import { createGmailConnector } from '../../src/index.js';
import type { Connector } from '@cockpit/connector-sdk';
import {
  COCKPIT_LABEL_ID,
  STARRED,
  historyAnswer,
  historyRecord,
  labelsAnswer,
  message,
  messageModifyAnswer,
  messagesPage,
  modifyAnswer,
  plainThread,
  profileAnswer,
  threadsPage,
} from '../gmail-payloads.js';
import { FakeHost } from './fake-host.js';

/**
 * Gmail and Google's token endpoint as a connector meets them over the network,
 * kept in memory and answering in the shapes `gmail-payloads.ts` records
 * (.claude/skills/testing/references/third-parties.md: faked at the network boundary, by
 * replacing `fetch`, so the connector does its own requests).
 *
 * A mailbox is changed the way a person changes one - `mark`, `unmark`, `bin`,
 * `arrives` - and the world writes the history Gmail would, so a case says what
 * happened to the mailbox and not what the history looks like.
 */

export const NOW = new Date('2026-10-09T12:00:00.000Z');
export const TOKEN_URL = 'https://oauth.example.test/token';
export const REVOKE_URL = 'https://oauth.example.test/revoke';
export const API = 'https://gmail.example.test';
export const ADDRESS = 'anna@example.com';

interface Thread {
  id: string;
  messages: ReturnType<typeof message>[];
}

export class GmailWorld {
  /** Newest first, as Gmail lists them. */
  #threads: Thread[] = [];
  #records: { at: number; record: ReturnType<typeof historyRecord> }[] = [];
  #historyId = 4_000;
  #oldestKept = 0;

  hasLabel = true;
  /** The labels somebody made besides Cockpit, by name; the id is derived from the name. */
  readonly #userLabels = new Map<string, string>();
  /** Conversations Gmail answers per list page; the real ceiling is far above what a case needs. */
  historyPageSize = 1000;
  /** What each next call to a path prefix answers instead, once each: `[status, body]`. */
  readonly failures: { prefix: string; status: number; body?: unknown }[] = [];
  /** Every request made, in order, as `METHOD path?query`. */
  readonly requests: string[] = [];
  /** Which token Google accepts: others are answered 401 until refreshed. */
  acceptedToken = 'a-good-access-token';
  /** What the token endpoint answers a refresh with. */
  refreshAnswer: { status: number; body: unknown } = {
    status: 200,
    body: { access_token: 'a-good-access-token', expires_in: 3599, scope: 'openid', token_type: 'Bearer' },
  };
  revoked: string[] = [];
  revokeStatus = 200;
  /** What `threads.modify` answers for a conversation, or `messages.modify` for an email, by id: a status other than 200 refuses it. */
  modifyStatus: (id: string) => number = () => 200;
  /** Emails Gmail answers per list page of `messages.list`; the real ceiling is 500. */
  emailPageSize = 500;

  /** What a person does in Gmail during a check, once: after it read the labels, before the history is answered. */
  beforeHistoryIsRead: (() => void) | null = null;

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? 'GET';
    this.requests.push(`${method} ${url.pathname}${url.search}`);

    if (url.origin + url.pathname === TOKEN_URL) {
      return json(this.refreshAnswer.body, this.refreshAnswer.status);
    }
    if (url.origin + url.pathname === REVOKE_URL) {
      this.revoked.push(String(new URLSearchParams(String(init?.body)).get('token')));
      return json({}, this.revokeStatus);
    }
    const failure = this.failures.findIndex((one) => url.pathname.includes(one.prefix));
    if (failure >= 0) {
      const [one] = this.failures.splice(failure, 1);
      return json(one!.body ?? {}, one!.status);
    }
    const bearer = new Headers(init?.headers).get('authorization');
    if (bearer !== `Bearer ${this.acceptedToken}`) return json({ error: { code: 401 } }, 401);

    const path = url.pathname.replace('/gmail/v1/users/me/', '');
    if (path === 'labels') {
      const userLabels = [...this.#userLabels].map(([id, name]) => ({ id, name }));
      return json(labelsAnswer({ cockpit: this.hasLabel, userLabels }));
    }
    if (path === 'profile') return json({ ...profileAnswer(String(this.#historyId)), emailAddress: ADDRESS });
    if (path === 'threads') return this.#list(url);
    if (path === 'messages') return this.#listEmails(url);
    if (path === 'history') {
      const meanwhile = this.beforeHistoryIsRead;
      this.beforeHistoryIsRead = null;
      meanwhile?.();
      return this.#history(url);
    }
    const modify = /^threads\/([^/]+)\/modify$/.exec(path);
    if (modify) return this.#modify(decodeURIComponent(modify[1]!), JSON.parse(String(init?.body)));
    const modifyEmail = /^messages\/([^/]+)\/modify$/.exec(path);
    if (modifyEmail) return this.#modifyEmail(decodeURIComponent(modifyEmail[1]!), JSON.parse(String(init?.body)));
    if (path === 'drafts' && method === 'POST') return this.#makeDraft(JSON.parse(String(init?.body)));
    const readDraft = /^drafts\/([^/]+)$/.exec(path);
    if (readDraft) {
      const id = decodeURIComponent(readDraft[1]!);
      const draft = this.#drafts.get(id);
      const held =
        draft && this.#threads.flatMap((thread) => thread.messages).find((one) => one.id === draft.messageId && one.labelIds.includes('DRAFT'));
      if (!held) return json({ error: { code: 404 } }, 404);
      // `users.drafts.update` replaces its message, the draft keeping its id (issue 1732).
      if (method === 'PUT') return this.#updateDraft(id, JSON.parse(String(init?.body)));
      // As Gmail answers it, a draft in the bin keeps the Bin's label on its message; `full` adds its payload, `raw` the message itself.
      const answered = { id: draft.messageId, threadId: draft.threadId, labelIds: held.labelIds };
      const format = url.searchParams.get('format');
      if (format === 'full') return json({ id, message: { ...answered, payload: held.payload } });
      if (format === 'raw') return json({ id, message: { ...answered, raw: draft.raw } });
      return json({ id, message: answered });
    }
    const readEmail = /^messages\/([^/]+)$/.exec(path);
    if (readEmail) {
      const id = decodeURIComponent(readEmail[1]!);
      const found = this.#threads.flatMap((thread) => thread.messages).find((one) => one.id === id);
      return found ? json(found) : json({ error: { code: 404 } }, 404);
    }
    const read = /^threads\/([^/]+)$/.exec(path);
    if (read) {
      const thread = this.#threads.find((one) => one.id === decodeURIComponent(read[1]!));
      return thread ? json({ id: thread.id, historyId: String(this.#historyId), messages: thread.messages }) : json({}, 404);
    }
    return json({}, 404);
  };

  /** A conversation arriving, carrying the marks it is given. */
  arrives(id: string, subject: string, text = `The text of ${id}.`, marks: readonly ('label' | 'star')[] = ['label']): void {
    const thread = plainThread(id, subject, text, { labelled: marks.includes('label'), starred: marks.includes('star') });
    this.#threads.unshift({ id, messages: [...thread.messages] });
    const message = thread.messages[0]!;
    this.#record({ added: message.id, threadId: id, labelIds: message.labelIds });
  }

  mark(threadId: string, mark: 'label' | 'star'): void {
    this.#change(threadId, mark, true);
  }

  unmark(threadId: string, mark: 'label' | 'star'): void {
    this.#change(threadId, mark, false);
  }

  /** A person's label put on a message of a conversation (its first, unless said), as Gmail records it. */
  label(threadId: string, name: string, onMessage = 0): void {
    this.#moveLabel(threadId, name, onMessage, true);
  }

  unlabel(threadId: string, name: string, onMessage = 0): void {
    this.#moveLabel(threadId, name, onMessage, false);
  }

  /** A label deleted: gone from the list of labels, while the history still names its id. */
  deletesLabel(name: string): void {
    for (const [id, held] of this.#userLabels) if (held === name) this.#userLabels.delete(id);
  }

  /** A label renamed: Gmail keeps its id and records nothing in the history. */
  rename(from: string, to: string): void {
    for (const [id, name] of this.#userLabels) if (name === from) this.#userLabels.set(id, to);
  }

  /**
   * A reply in a conversation, carrying the labels given by name and not the
   * mark - from Pieter unless said, or `sent` from this mailbox (from its own
   * address unless said), which Gmail labels Sent and not Inbox, and to this
   * mailbox unless said. Answers the reply's id.
   */
  replies(
    threadId: string,
    labels: readonly string[] = [],
    {
      from,
      to,
      sent = false,
      text = 'A reply.',
      sentAt = '2026-10-02T08:30:00Z',
      subject,
    }: { from?: string; to?: string; sent?: boolean; text?: string; sentAt?: string; subject?: string } = {},
  ): string {
    const thread = this.#thread(threadId);
    const reply = message(threadId, {
      id: `${threadId}-r${thread.messages.length}`,
      sentAt,
      plain: text,
      labelled: false,
      ...(subject !== undefined ? { subject } : {}),
      ...(to !== undefined ? { to } : {}),
      ...(from ? { from } : sent ? { from: `Anna Peeters <${ADDRESS}>` } : {}),
    });
    reply.labelIds = [
      ...(sent ? ['SENT'] : reply.labelIds),
      ...labels.map((name) => this.#idOfLabel(name)),
    ];
    thread.messages.push(reply);
    this.#record({ added: reply.id, threadId, labelIds: reply.labelIds });
    return reply.id;
  }

  /**
   * An email sent from this mailbox in a conversation of its own, as Gmail files
   * one: the Sent label and no Inbox. `text` is what Gmail shows of it as a snippet.
   */
  sends(threadId: string, subject: string, to: string, sentAt: string, text = `The text of ${threadId}.`): void {
    const sent = message(threadId, { id: threadId, sentAt, subject, to, from: `Anna Peeters <${ADDRESS}>`, plain: text, labelled: false });
    sent.labelIds = ['SENT'];
    this.#threads.unshift({ id: threadId, messages: [sent] });
    this.#record({ added: sent.id, threadId, labelIds: sent.labelIds });
  }

  /** A draft being written in a conversation, which Gmail records as a message added with the Draft label. */
  drafts(threadId: string): string {
    const thread = this.#thread(threadId);
    const draft = message(threadId, { id: `${threadId}-d${thread.messages.length}`, sentAt: '2026-10-03T08:30:00Z', plain: 'Half a reply', labelled: false });
    draft.labelIds = ['DRAFT'];
    thread.messages.push(draft);
    this.#record({ added: draft.id, threadId, labelIds: draft.labelIds });
    return draft.id;
  }

  /** Every draft `users.drafts.create` was asked for, in order: its message decoded from `raw`, and the conversation it was asked in. */
  readonly draftsAsked: { text: string; threadId: string | null }[] = [];
  /** Every draft `users.drafts.update` replaced, in order: its id, the message decoded from `raw`, and the conversation named (issue 1732). */
  readonly draftsUpdated: { id: string; text: string; threadId: string | null }[] = [];
  readonly #drafts = new Map<string, { messageId: string; threadId: string; raw: string }>();

  /**
   * A draft edited in Gmail (issue 1732): its words written anew - and, where
   * `attaching`, a file added, which makes its message one of parts.
   */
  editsTheDraft(draftId: string, words: string, { attaching = false }: { attaching?: boolean } = {}): void {
    const held = this.#email(this.#drafts.get(draftId)!.messageId);
    held.payload = attaching
      ? { ...message('x', { id: 'x', sentAt: '2026-10-09T12:00:00Z', plain: words }).payload, mimeType: 'multipart/mixed' }
      : message('x', { id: 'x', sentAt: '2026-10-09T12:00:00Z', plain: words }).payload;
  }

  /** A draft's message as Gmail now holds it, in raw text, as a person's mail app saving it would leave it. */
  replacesTheDraftRaw(draftId: string, text: string): void {
    let binary = '';
    for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
    this.#drafts.get(draftId)!.raw = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  #updateDraft(id: string, body: { id?: string; message: { raw: string; threadId?: string } }): Response {
    const draft = this.#drafts.get(id)!;
    const text = new TextDecoder().decode(Uint8Array.from(atob(body.message.raw.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
    this.draftsUpdated.push({ id, text, threadId: body.message.threadId ?? null });
    draft.raw = body.message.raw;
    const held = this.#email(draft.messageId);
    // As Gmail reads the new message back: its words, a look after the rewrite seeing them.
    held.payload = message('x', { id: 'x', sentAt: '2026-10-09T12:00:00Z', plain: wordsOfRaw(text), from: `Anna Peeters <${ADDRESS}>` }).payload;
    return json({ id, message: { id: held.id, threadId: draft.threadId, labelIds: held.labelIds } });
  }

  /** A draft sent from Gmail where it stands, by the draft's id (`users.drafts.create` answered it). */
  sendsTheDraft(draftId: string, sentAt = '2026-10-09T12:30:00Z'): void {
    const { messageId } = this.#drafts.get(draftId)!;
    this.#email(messageId).internalDate = String(Date.parse(sentAt));
    this.sendsDraft(messageId);
  }

  /** A draft deleted from Gmail unsent, by the draft's id. */
  deletesTheDraft(draftId: string): void {
    this.deleteEmail(this.#drafts.get(draftId)!.messageId);
  }

  /** A draft moved to the bin unsent, by the draft's id: Gmail keeps it, labelled Bin, until the bin is emptied. */
  binsTheDraft(draftId: string): void {
    this.binEmail(this.#drafts.get(draftId)!.messageId);
  }

  #makeDraft(body: { message: { raw: string; threadId?: string } }): Response {
    const text = new TextDecoder().decode(Uint8Array.from(atob(body.message.raw.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
    this.draftsAsked.push({ text, threadId: body.message.threadId ?? null });
    const n = this.#drafts.size + 1;
    const messageId = `draft-message-${n}`;
    const threadId = body.message.threadId ?? messageId;
    const draft = message(threadId, { id: messageId, sentAt: '2026-10-09T12:00:00Z', plain: wordsOfRaw(text), labelled: false, from: `Anna Peeters <${ADDRESS}>` });
    draft.labelIds = ['DRAFT'];
    const thread = this.#threads.find((one) => one.id === threadId);
    if (thread) thread.messages.push(draft);
    else this.#threads.unshift({ id: threadId, messages: [draft] });
    this.#record({ added: messageId, threadId, labelIds: draft.labelIds });
    const id = `r-${n}`;
    this.#drafts.set(id, { messageId, threadId, raw: body.message.raw });
    return json({ id, message: { id: messageId, threadId, labelIds: draft.labelIds } });
  }

  /** The messages read one by one, in order - what a run spent on reading turns. */
  emailReads(): string[] {
    return this.requests.filter((one) => /GET .*messages\/[^/?]+\?format=/.test(one)).map((one) => /messages\/([^/?]+)/.exec(one)![1]!);
  }

  /**
   * Another email in a conversation, with its own id, subject and text, carrying the marks and user labels given -
   * which is how two unrelated emails come to share one conversation.
   */
  emailArrives(
    threadId: string,
    emailId: string,
    subject: string,
    text = `The text of ${emailId}.`,
    { marks = [], labels = [] }: { marks?: readonly ('label' | 'star')[]; labels?: readonly string[] } = {},
  ): void {
    const thread = this.#thread(threadId);
    const sentAt = new Date(Date.UTC(2026, 9, 1 + thread.messages.length, 8, 30)).toISOString();
    const email = message(threadId, {
      id: emailId,
      sentAt,
      subject,
      plain: text,
      labelled: marks.includes('label'),
      starred: marks.includes('star'),
    });
    email.labelIds = [...email.labelIds, ...labels.map((name) => this.#idOfLabel(name))];
    thread.messages.push(email);
    this.#record({ added: email.id, threadId, labelIds: email.labelIds });
  }

  /**
   * An email arriving as it was built (`linkedin-notifications.ts`), in the
   * conversation it names: a new one, or the existing one it joins.
   */
  receives(email: ReturnType<typeof message>): void {
    const thread = this.#threads.find((one) => one.id === email.threadId);
    if (thread) thread.messages.push(email);
    else this.#threads.unshift({ id: email.threadId, messages: [email] });
    this.#record({ added: email.id, threadId: email.threadId, labelIds: email.labelIds });
  }

  /** One email starred, as a person does it in Gmail's list of messages: the others of its conversation are not. */
  star(emailId: string): void {
    this.#changeEmail(emailId, STARRED, true);
  }

  unstar(emailId: string): void {
    this.#changeEmail(emailId, STARRED, false);
  }

  /** One email moved to the bin, which keeps its labels. */
  binEmail(emailId: string): void {
    this.#changeEmail(emailId, 'TRASH', true);
  }

  /** One email taken back out of the bin, with the labels it kept there. */
  unbinEmail(emailId: string): void {
    this.#changeEmail(emailId, 'TRASH', false);
  }

  /**
   * A draft sent where it stands, keeping its id: the Draft label taken off and
   * Sent put on, a record each - the history a draft that is not replaced by a
   * new message on sending would leave.
   */
  sendsDraft(draftId: string): void {
    this.#changeEmail(draftId, 'DRAFT', false);
    this.#changeEmail(draftId, 'SENT', true);
  }

  /** One email deleted for good: gone from its conversation, which goes with its last. */
  deleteEmail(emailId: string): void {
    const thread = this.#threads.find((one) => one.messages.some((email) => email.id === emailId));
    if (!thread) throw new Error(`no email ${emailId}`);
    thread.messages = thread.messages.filter((email) => email.id !== emailId);
    if (thread.messages.length === 0) this.#threads = this.#threads.filter((one) => one !== thread);
    this.#record({ deleted: emailId, threadId: thread.id });
  }

  /** The labels of one email. */
  labelsOfEmail(emailId: string): string[] {
    return this.#email(emailId).labelIds;
  }

  /** The conversations read, in order, whatever the format - what a run spent on reading. */
  threadReads(): string[] {
    return this.requests.filter((one) => /GET .*threads\/[^/?]+\?format=/.test(one)).map((one) => /threads\/([^/?]+)/.exec(one)![1]!);
  }

  #idOfLabel(name: string): string {
    if (name === 'Cockpit') return COCKPIT_LABEL_ID;
    if (name === name.toUpperCase()) return name; // Gmail's own: INBOX, UNREAD, CATEGORY_PROMOTIONS
    for (const [id, called] of this.#userLabels) if (called === name) return id;
    const id = `Label_${100 + this.#userLabels.size}`;
    this.#userLabels.set(id, name);
    return id;
  }

  #moveLabel(threadId: string, name: string, onMessage: number, on: boolean): void {
    const id = this.#idOfLabel(name);
    const message = this.#thread(threadId).messages[onMessage]!;
    message.labelIds = on ? [...new Set([...message.labelIds, id])] : message.labelIds.filter((one) => one !== id);
    this.#record(
      on
        ? { labelled: message.id, threadId, with: [id], labelIds: message.labelIds }
        : { unlabelled: message.id, threadId, with: [id], labelIds: message.labelIds },
    );
  }

  /** A label somebody made that no message carries yet. */
  hasUserLabel(name: string): void {
    this.#idOfLabel(name);
  }

  /** A label deleted: Gmail drops it from the list and from every message that carried it. */
  deleteUserLabel(name: string): void {
    for (const [id, called] of this.#userLabels) {
      if (called !== name) continue;
      this.#userLabels.delete(id);
      for (const thread of this.#threads) for (const message of thread.messages) message.labelIds = message.labelIds.filter((one) => one !== id);
    }
  }

  /** A conversation archived: Gmail takes the Inbox label off every message of it. */
  archives(threadId: string): void {
    for (const message of this.#thread(threadId).messages) message.labelIds = message.labelIds.filter((one) => one !== 'INBOX');
  }

  bin(threadId: string): void {
    for (const message of this.#thread(threadId).messages) {
      message.labelIds = message.labelIds.filter((one) => one !== 'INBOX');
      this.#changeEmail(message.id, 'TRASH', true);
    }
  }

  /** Gmail forgetting its history up to now, as it does after about a week. */
  forgetHistory(): void {
    this.#oldestKept = this.#historyId;
  }

  labelsOf(threadId: string): string[] {
    return this.#thread(threadId).messages[0]!.labelIds;
  }

  /** The names of the labels on every message of a conversation: Gmail's own as they are, the person's by name. */
  labelNamesOf(threadId: string): string[] {
    const ids = [...new Set(this.#thread(threadId).messages.flatMap((one) => one.labelIds))];
    return ids.map((id) => (id === COCKPIT_LABEL_ID ? 'Cockpit' : (this.#userLabels.get(id) ?? id)));
  }

  /** The requests made to Google's API for a conversation read in full - what a run spent on reading. */
  readsInFull(): string[] {
    return this.requests.filter((one) => /GET .*threads\/[^/?]+\?format=full/.test(one)).map((one) => /threads\/([^/?]+)/.exec(one)![1]!);
  }

  gmailCalls(): number {
    return this.requests.filter((one) => one.includes('/gmail/v1/')).length;
  }

  forget(): void {
    this.requests.length = 0;
  }

  connector(options: { now?: () => Date } = {}): Connector {
    return createGmailConnector({
      clientId: 'gmails-own-client',
      clientSecret: 'gmails-own-secret',
      apiOrigin: API,
      endpoints: { tokenEndpoint: TOKEN_URL, revocationEndpoint: REVOKE_URL },
      fetch: this.fetch,
      now: options.now ?? (() => NOW),
    });
  }

  #thread(id: string): Thread {
    const thread = this.#threads.find((one) => one.id === id);
    if (!thread) throw new Error(`no conversation ${id}`);
    return thread;
  }

  #email(emailId: string): ReturnType<typeof message> {
    for (const thread of this.#threads) {
      const found = thread.messages.find((one) => one.id === emailId);
      if (found) return found;
    }
    throw new Error(`no email ${emailId}`);
  }

  /** A mark put on, or taken off, every email of a conversation - as a label does in conversation view - leaving the history Gmail does: one record for each email changed. */
  #change(threadId: string, mark: 'label' | 'star', on: boolean): void {
    const markId = mark === 'label' ? COCKPIT_LABEL_ID : STARRED;
    for (const message of this.#thread(threadId).messages) this.#changeEmail(message.id, markId, on);
  }

  #changeEmail(emailId: string, markId: string, on: boolean): void {
    const message = this.#email(emailId);
    message.labelIds = on ? [...new Set([...message.labelIds, markId])] : message.labelIds.filter((one) => one !== markId);
    const threadId = message.threadId;
    this.#record(
      on
        ? { labelled: message.id, threadId, with: [markId], labelIds: message.labelIds }
        : { unlabelled: message.id, threadId, with: [markId], labelIds: message.labelIds },
    );
  }

  #record(change: Parameters<typeof historyRecord>[1]): void {
    this.#historyId += 1;
    this.#records.push({ at: this.#historyId, record: historyRecord(String(this.#historyId), change) });
  }

  #carrying(markId: string): Thread[] {
    return this.#threads.filter((thread) =>
      thread.messages.some((message) => message.labelIds.includes(markId) && !message.labelIds.includes('TRASH')),
    );
  }

  #list(url: URL): Response {
    const markId = url.searchParams.get('labelIds')!;
    const size = Number(url.searchParams.get('maxResults'));
    const offset = Number(url.searchParams.get('pageToken') ?? 0);
    const all = this.#carrying(markId).map((one) => one.id);
    const page = all.slice(offset, offset + size);
    return json(threadsPage(page, offset + size < all.length ? String(offset + size) : undefined));
  }

  /**
   * `messages.list` by label, or by `q=from:<address>` (or `from:(<address> OR <address>)`): the emails carrying
   * the label, or sent from the address, newest first, the bin and spam left out
   * as Gmail leaves them.
   */
  #listEmails(url: URL): Response {
    const query = url.searchParams.get('q') ?? '';
    const search = /^from:\((.+)\)$/.exec(query)?.[1]?.split(' OR ') ?? (/^from:(\S+)$/.exec(query) ? [/^from:(\S+)$/.exec(query)![1]!] : null);
    if (search) {
      const sentBy = this.#threads.flatMap((thread) =>
        [...thread.messages]
          .reverse()
          .filter((one) => !one.labelIds.includes('TRASH') && search.some((address) => JSON.stringify(one.payload.headers).toLowerCase().includes(`<${address.toLowerCase()}>`)))
          .map((one) => ({ id: one.id, threadId: thread.id })),
      );
      return json(messagesPage(sentBy.slice(0, Number(url.searchParams.get('maxResults')))));
    }
    const period = /^after:(\d+) before:(\d+) -in:sent -in:drafts$/.exec(query);
    if (period) {
      // Newsletter search: the period's mail but sent mail and drafts, newest first, a page of `maxResults` from `pageToken`.
      const after = Number(period[1]) * 1000;
      const before = Number(period[2]) * 1000;
      const all = this.#threads
        .flatMap((thread) => thread.messages.map((one) => ({ id: one.id, threadId: thread.id, at: Number(one.internalDate), labels: one.labelIds })))
        .filter((one) => one.at >= after && one.at < before && !one.labels.some((label) => ['SENT', 'DRAFT', 'TRASH', 'SPAM'].includes(label)))
        .sort((a, b) => b.at - a.at);
      const size = Math.min(Number(url.searchParams.get('maxResults')), this.emailPageSize);
      const offset = Number(url.searchParams.get('pageToken') ?? 0);
      return json(messagesPage(all.slice(offset, offset + size), offset + size < all.length ? String(offset + size) : undefined));
    }
    if (query === '-in:drafts') {
      // The newest messages of all mail but drafts, newest first, the bin and spam left out as Gmail leaves them.
      const either = this.#threads
        .flatMap((thread) =>
          thread.messages
            .filter((one) => !one.labelIds.includes('DRAFT') && !one.labelIds.includes('SPAM') && !one.labelIds.includes('TRASH'))
            .map((one) => ({ id: one.id, threadId: thread.id, at: Number(one.internalDate) })),
        )
        .sort((a, b) => b.at - a.at)
        .slice(0, Number(url.searchParams.get('maxResults')));
      return json(messagesPage(either.map(({ id, threadId }) => ({ id, threadId }))));
    }
    const markId = url.searchParams.get('labelIds')!;
    const size = Math.min(Number(url.searchParams.get('maxResults')), this.emailPageSize);
    const offset = Number(url.searchParams.get('pageToken') ?? 0);
    const all = this.#threads.flatMap((thread) =>
      [...thread.messages]
        .reverse()
        .filter((one) => one.labelIds.includes(markId) && !one.labelIds.includes('TRASH'))
        .map((one) => ({ id: one.id, threadId: thread.id })),
    );
    const page = all.slice(offset, offset + size);
    return json(messagesPage(page, offset + size < all.length ? String(offset + size) : undefined));
  }

  #modifyEmail(emailId: string, body: { addLabelIds?: string[]; removeLabelIds?: string[] }): Response {
    const status = this.modifyStatus(emailId);
    if (status !== 200) return json({ error: { code: status } }, status);
    const exists = this.#threads.some((thread) => thread.messages.some((one) => one.id === emailId));
    if (!exists) return json({}, 404);
    const [markId, on] = body.addLabelIds ? [body.addLabelIds[0]!, true] : [body.removeLabelIds![0]!, false];
    if (this.#email(emailId).labelIds.includes(markId) !== on) this.#changeEmail(emailId, markId, on);
    return json(messageModifyAnswer(this.#email(emailId)));
  }

  #history(url: URL): Response {
    const start = Number(url.searchParams.get('startHistoryId'));
    if (start < this.#oldestKept) return json({ error: { code: 404 } }, 404);
    const offset = Number(url.searchParams.get('pageToken') ?? 0);
    // Asked for one label, Gmail answers only the records of messages carrying
    // it or moving it - which is why a reply, arriving without the star, is
    // absent from a history read by the star. A deletion says no labels, and is kept.
    const labelId = url.searchParams.get('labelId');
    const concerns = (record: ReturnType<typeof historyRecord>) => {
      if (labelId === null || 'messagesDeleted' in record) return true;
      const entries = [
        ...('messagesAdded' in record ? record.messagesAdded : []),
        ...('labelsAdded' in record ? record.labelsAdded : []),
        ...('labelsRemoved' in record ? record.labelsRemoved : []),
      ] as { message: { labelIds: readonly string[] }; labelIds?: readonly string[] }[];
      return entries.some((entry) => entry.message.labelIds.includes(labelId) || (entry.labelIds ?? []).includes(labelId));
    };
    const wanted = this.#records.filter((one) => one.at > start && concerns(one.record));
    const page = wanted.slice(offset, offset + this.historyPageSize);
    return json(
      historyAnswer(
        page.map((one) => one.record),
        {
          historyId: String(this.#historyId),
          ...(offset + this.historyPageSize < wanted.length ? { nextPageToken: String(offset + this.historyPageSize) } : {}),
        },
      ),
    );
  }

  #modify(threadId: string, body: { addLabelIds?: string[]; removeLabelIds?: string[] }): Response {
    const status = this.modifyStatus(threadId);
    if (status !== 200) return json({ error: { code: status } }, status);
    const thread = this.#threads.find((one) => one.id === threadId);
    if (!thread) return json({}, 404);
    const [markIds, on] = body.addLabelIds ? [body.addLabelIds, true] : [body.removeLabelIds!, false];
    for (const markId of markIds) {
      for (const message of thread.messages) {
        if (message.labelIds.includes(markId) !== on) this.#changeEmail(message.id, markId, on);
      }
    }
    return json(modifyAnswer({ id: thread.id, historyId: String(this.#historyId), messages: thread.messages }));
  }
}

/** A draft's words as Gmail reads them back from its raw message: the body after the headers, decoded as its encoding says. */
function wordsOfRaw(text: string): string {
  const [headers = '', ...rest] = text.split('\r\n\r\n');
  const after = rest.join('\r\n\r\n');
  return /^Content-Transfer-Encoding: base64$/im.test(headers)
    ? new TextDecoder().decode(Uint8Array.from(atob(after.replace(/\s+/g, '')), (c) => c.charCodeAt(0)))
    : after;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A host holding a Gmail credential the way the generic sign-in seals it, with an access token that has hours left. */
export function signedInHost(options: { choice?: string | null; expiresAt?: string | null; accessToken?: string } = {}): FakeHost {
  const expiresAt = options.expiresAt === undefined ? '2026-10-09T13:00:00.000Z' : options.expiresAt;
  return new FakeHost({
    ...(options.choice === undefined ? {} : { choice: options.choice }),
    credential: {
      credential: JSON.stringify({
        access_token: options.accessToken ?? 'a-good-access-token',
        refresh_token: 'the-refresh-token',
        scope: 'openid email https://www.googleapis.com/auth/gmail.modify',
        token_type: 'Bearer',
        ...(expiresAt ? { expires_at: expiresAt } : {}),
      }),
    },
  });
}
