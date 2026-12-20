/**
 * Gmail's answers to the three calls the connector reads, in the shapes
 * Gmail answers them ("Bring in the conversations already labelled Cockpit as
 * tasks", issue 725): `users.labels.list`, `users.threads.list` and
 * `users.threads.get` with `format=full`, plus `users.getProfile` and
 * `users.history.list` (issue 726). A check reads a conversation again with
 * `format=minimal` (issue 727), which answers the same messages and labels
 * without their bodies, and changes its labels with `users.threads.modify`
 * (issue 728).
 *
 * Every field Gmail sends is kept, whether the connector reads it or not, so
 * these stay comparable to a live answer field for field - which is what the
 * scheduled contract test does against a real mailbox
 * (tests/contract/recorded-answers.test.ts). A failure there means these describe a
 * Gmail that no longer exists, and updating them is priority work.
 *
 * Builders rather than constants, because each case needs its own
 * conversations; the shapes are the same in every one.
 */

/** The id Gmail gives a label somebody made, as it names the first one. */
export const COCKPIT_LABEL_ID = 'Label_3409857126543';

/** Gmail's own label for a starred message (issue 822). */
export const STARRED = 'STARRED';

/** What a body is sent as: UTF-8, base64 in its URL-safe alphabet, unpadded. */
export function bodyData(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** `users.labels.list`: the system labels every mailbox has, and Cockpit where it was made. */
export function labelsAnswer({
  cockpit = true,
  named = 'Cockpit',
  userLabels = [],
}: { cockpit?: boolean; named?: string; userLabels?: readonly { id: string; name: string }[] } = {}) {
  return {
    labels: [
      { id: 'CHAT', name: 'CHAT', messageListVisibility: 'hide', labelListVisibility: 'labelHide', type: 'system' },
      { id: 'SENT', name: 'SENT', type: 'system' },
      { id: 'INBOX', name: 'INBOX', type: 'system' },
      { id: 'IMPORTANT', name: 'IMPORTANT', messageListVisibility: 'hide', labelListVisibility: 'labelHide', type: 'system' },
      { id: 'TRASH', name: 'TRASH', messageListVisibility: 'hide', labelListVisibility: 'labelHide', type: 'system' },
      { id: 'UNREAD', name: 'UNREAD', type: 'system' },
      { id: 'STARRED', name: 'STARRED', type: 'system' },
      { id: 'CATEGORY_PROMOTIONS', name: 'CATEGORY_PROMOTIONS', type: 'system' },
      ...userLabels.map(({ id, name }) => ({
        id,
        name,
        messageListVisibility: 'show',
        labelListVisibility: 'labelShow',
        type: 'user',
      })),
      ...(cockpit
        ? [
            {
              id: COCKPIT_LABEL_ID,
              name: named,
              messageListVisibility: 'show',
              labelListVisibility: 'labelShow',
              type: 'user',
            },
          ]
        : []),
    ],
  };
}

/** `users.getProfile`. */
export function profileAnswer(historyId = '4815162342') {
  return { emailAddress: 'anna@example.com', messagesTotal: 1532, threadsTotal: 1170, historyId };
}

/** `users.threads.list`: one page of ids, and where the next one starts. */
export function threadsPage(threadIds: readonly string[], nextPageToken?: string) {
  return {
    threads: threadIds.map((id) => ({ id, snippet: `A snippet of ${id}`, historyId: '4815162300' })),
    ...(nextPageToken ? { nextPageToken } : {}),
    resultSizeEstimate: threadIds.length,
  };
}

/** `users.messages.list`: one page of emails' ids and their conversations', and where the next one starts. */
export function messagesPage(emails: readonly { id: string; threadId: string }[], nextPageToken?: string) {
  return {
    messages: emails.map(({ id, threadId }) => ({ id, threadId })),
    ...(nextPageToken ? { nextPageToken } : {}),
    resultSizeEstimate: emails.length,
  };
}

interface MessageOptions {
  readonly id: string;
  readonly sentAt: string;
  readonly subject?: string;
  readonly from?: string;
  /** Whom it was sent to, as the To header says it; this mailbox unless said. */
  readonly to?: string;
  /** Whom it was copied to, as the Cc header says it; no Cc header unless said. */
  readonly cc?: string;
  readonly labelled?: boolean;
  /** Starred, as Outlook's flag for follow-up stars it (issue 822). */
  readonly starred?: boolean;
  /** In the bin, which keeps whatever labels the message had. */
  readonly trashed?: boolean;
  /** The List-Unsubscribe header, as a newsletter carries it; none unless said. */
  readonly unsubscribe?: string;
  /** Sent from this mailbox: carries the Sent label instead of the Inbox's. */
  readonly sent?: boolean;
  /** The parts of the message: one plain text, one HTML, or both as multipart/alternative. */
  readonly plain?: string;
  readonly html?: string;
}

function header(name: string, value: string) {
  return { name, value };
}

/** One message as `users.threads.get` with `format=full` carries it. */
export function message(threadId: string, options: MessageOptions) {
  const headers = [
    header('Delivered-To', 'anna@example.com'),
    header('Date', new Date(options.sentAt).toUTCString()),
    header('From', options.from ?? 'Pieter Claes <pieter@example.com>'),
    header('To', options.to ?? 'anna@example.com'),
    ...(options.cc === undefined ? [] : [header('Cc', options.cc)]),
    ...(options.subject === undefined ? [] : [header('Subject', options.subject)]),
    header('Message-ID', `<${options.id}@mail.example.com>`),
    ...(options.unsubscribe === undefined ? [] : [header('List-Unsubscribe', options.unsubscribe)]),
  ];
  const plainPart = (partId: string, text: string) => ({
    partId,
    mimeType: 'text/plain',
    filename: '',
    headers: [header('Content-Type', 'text/plain; charset="UTF-8"')],
    body: { size: text.length, data: bodyData(text) },
  });
  const htmlPart = (partId: string, html: string) => ({
    partId,
    mimeType: 'text/html',
    filename: '',
    headers: [header('Content-Type', 'text/html; charset="UTF-8"')],
    body: { size: html.length, data: bodyData(html) },
  });
  const payload =
    options.plain !== undefined && options.html !== undefined
      ? {
          partId: '',
          mimeType: 'multipart/alternative',
          filename: '',
          headers: [...headers, header('Content-Type', 'multipart/alternative; boundary="000000000000abc"')],
          body: { size: 0 },
          parts: [plainPart('0', options.plain), htmlPart('1', options.html)],
        }
      : options.html !== undefined
        ? { ...htmlPart('', options.html), headers: [...headers, ...htmlPart('', '').headers] }
        : { ...plainPart('', options.plain ?? ''), headers: [...headers, ...plainPart('', '').headers] };
  return {
    id: options.id,
    threadId,
    labelIds: [
      ...(options.trashed ? ['TRASH', 'UNREAD'] : options.sent ? ['SENT'] : ['INBOX', 'UNREAD']),
      ...(options.labelled === false ? [] : [COCKPIT_LABEL_ID]),
      ...(options.starred ? [STARRED] : []),
    ],
    snippet: (options.plain ?? '').slice(0, 100),
    sizeEstimate: 4096,
    historyId: '4815162300',
    internalDate: String(Date.parse(options.sentAt)),
    payload,
  };
}

/** `users.threads.get` with `format=full`: the conversation and every message in it, oldest first. */
export function threadAnswer(id: string, messages: readonly ReturnType<typeof message>[]) {
  return { id, historyId: '4815162300', messages };
}

/**
 * `users.threads.modify` ("Take the Cockpit label off in Gmail when its task
 * is done in Cockpit", issue 728): the conversation, each message carrying
 * only its id and its labels after the change.
 */
export function modifyAnswer(thread: unknown) {
  const { id, historyId, messages } = thread as {
    id: string;
    historyId: string;
    messages: { id: string; threadId: string; labelIds: string[] }[];
  };
  return { id, historyId, messages: messages.map((one) => ({ id: one.id, threadId: one.threadId, labelIds: one.labelIds })) };
}

/** `users.messages.modify`: the one email, carrying its id and its labels after the change. */
export function messageModifyAnswer(email: { id: string; threadId: string; labelIds: readonly string[] }) {
  return { id: email.id, threadId: email.threadId, labelIds: email.labelIds };
}

/** The commonest conversation: one labelled plain-text message - or that message unlabelled, starred, or in the bin. */
export function plainThread(
  id: string,
  subject = `About ${id}`,
  text = `The text of ${id}.`,
  { labelled = true, starred = false, trashed = false }: { labelled?: boolean; starred?: boolean; trashed?: boolean } = {},
) {
  return threadAnswer(id, [message(id, { id, sentAt: '2026-10-01T08:30:00Z', subject, plain: text, labelled, starred, trashed })]);
}

/** What one history record says happened to one message. */
type HistoryChange =
  | { readonly added: string; readonly threadId: string; readonly labelIds: readonly string[] }
  | { readonly deleted: string; readonly threadId: string }
  | { readonly labelled: string; readonly threadId: string; readonly with: readonly string[]; readonly labelIds: readonly string[] }
  | { readonly unlabelled: string; readonly threadId: string; readonly with: readonly string[]; readonly labelIds: readonly string[] };

/**
 * One record of `users.history.list`: what changed at one history position -
 * a message arriving or deleted for good, or labels added to or taken off a
 * message. `labelIds` on a change is the message's labels after it, `with`
 * the labels it moved; binning a message is `TRASH` added to it.
 */
export function historyRecord(id: string, change: HistoryChange) {
  const messageOf = (messageId: string, threadId: string, labelIds: readonly string[]) => ({
    id: messageId,
    threadId,
    labelIds,
  });
  if ('deleted' in change) {
    return {
      id,
      messages: [{ id: change.deleted, threadId: change.threadId }],
      messagesDeleted: [{ message: { id: change.deleted, threadId: change.threadId } }],
    };
  }
  if ('added' in change) {
    return {
      id,
      messages: [{ id: change.added, threadId: change.threadId }],
      messagesAdded: [{ message: messageOf(change.added, change.threadId, change.labelIds) }],
    };
  }
  if ('labelled' in change) {
    return {
      id,
      messages: [{ id: change.labelled, threadId: change.threadId }],
      labelsAdded: [{ message: messageOf(change.labelled, change.threadId, change.labelIds), labelIds: change.with }],
    };
  }
  return {
    id,
    messages: [{ id: change.unlabelled, threadId: change.threadId }],
    labelsRemoved: [{ message: messageOf(change.unlabelled, change.threadId, change.labelIds), labelIds: change.with }],
  };
}

/** `users.history.list`: one page of records, where the next one starts, and the mailbox's position now. */
export function historyAnswer(
  records: readonly ReturnType<typeof historyRecord>[],
  { historyId = '4815162400', nextPageToken }: { historyId?: string; nextPageToken?: string } = {},
) {
  return { ...(records.length > 0 ? { history: records } : {}), ...(nextPageToken ? { nextPageToken } : {}), historyId };
}
