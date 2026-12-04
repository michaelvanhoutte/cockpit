import { SourceError, type OnDemandHost, type RecentEmail, type SentEmail } from '@cockpit/connector-sdk';
import { credentialIn } from './credential.js';
import {
  ChangeRefused,
  Mailbox,
  NotAnswering,
  OutOfCalls,
  SIGN_IN_UNREADABLE,
  SignInLost,
  type GmailConnectorConfig,
} from './mailbox.js';
import { EXCERPT_LENGTH, NO_SUBJECT, SENT, TITLE_LENGTH, conversationLink, cutTo, headerOf, oneLine, othersOn, sentAt, withoutQuotedText, type GmailMessage } from './messages.js';
import { sendsFromIn } from './sync.js';

/**
 * *Follow a sent email…* ("Follow a sent email… in Capture", issue 1710): the
 * newest emails sent from the mailbox, read while the person waits and changing
 * nothing. `users.messages.list` with the Sent label answers their ids newest
 * first
 * (https://developers.google.com/gmail/api/reference/rest/v1/users.messages/list),
 * and each is read once in `metadata` format for its conversation, subject,
 * recipients, time and snippet
 * (https://developers.google.com/gmail/api/reference/rest/v1/users.messages/get).
 */

/**
 * The calls one listing may spend: a refresh, the mailbox's address where no
 * run has saved it yet, the list, and one read for each of up to ten emails.
 */
const CALLS_PER_LISTING = 14;

/** How many times the limit the list asks for, since several of the newest may be one conversation's. */
const OVER_FETCH = 3;

/**
 * The headers a listing is built from: the subject and whom it is with, and, for the others' addresses on the email (issue 2169),
 * who wrote it and the Cc.
 */
const LISTED_HEADERS = ['Subject', 'To', 'From', 'Cc'];

/**
 * What the list asks Gmail for when it lists received mail as well: the newest messages of all mail but drafts (the bin and spam are left out as the
 * list leaves them), which `sentIds` cuts to one a conversation. Not the inbox's: an archived conversation's reply would be missed, and the email you
 * wrote before it listed as the newest.
 */
const ALL_BUT_DRAFTS = '-in:drafts';

export async function listGmailSent(host: OnDemandHost, config: GmailConnectorConfig, limit: number): Promise<SentEmail[]> {
  return (await listGmail(host, config, limit, false)).map(({ byYou: _yours, ...sent }) => sent);
}

/**
 * *Follow an email…* ("Mail follow-up: an existing Item can't follow an email", issue 2073): the newest conversations of the
 * all mail, each as its newest message, saying whether you wrote it. The same two calls as the sent list, the first
 * asking `-in:drafts` for the newest messages of any mail rather than the Sent label's.
 */
export function listGmailEmails(host: OnDemandHost, config: GmailConnectorConfig, limit: number): Promise<RecentEmail[]> {
  return listGmail(host, config, limit, true);
}

async function listGmail(host: OnDemandHost, config: GmailConnectorConfig, limit: number, withReceived: boolean): Promise<RecentEmail[]> {
  try {
    const credential = credentialIn(await host.getCredentials());
    if (!credential) throw new SignInLost(SIGN_IN_UNREADABLE);
    const mailbox = new Mailbox(host, config, credential, { left: CALLS_PER_LISTING });
    const saved = (await host.getState()) as { address?: unknown; sendsFrom?: unknown } | null;
    // The addresses this mailbox was seen sending from, so a send-as alias is not somebody else's on the email (issue 2169).
    const sendsFrom = sendsFromIn(saved?.sendsFrom);
    // Asked first, one by one: the first call settles the access token the reads then share.
    const asked = withReceived ? `q=${encodeURIComponent(ALL_BUT_DRAFTS)}` : `labelIds=${SENT}`;
    const ids = sentIds(await mailbox.get(`messages?${asked}&maxResults=${limit * OVER_FETCH}`), limit);
    if (ids.length === 0) return [];
    const address =
      typeof saved?.address === 'string' && saved.address
        ? saved.address
        : (((await mailbox.get('profile')) as { emailAddress?: unknown } | null)?.emailAddress ?? '');
    const query = new URLSearchParams({ format: 'metadata' });
    for (const name of LISTED_HEADERS) query.append('metadataHeaders', name);
    const read = await Promise.all(ids.map((id) => mailbox.get(`messages/${encodeURIComponent(id)}?${query}`)));
    return read
      .map((answer) => sentEmailIn(answer, typeof address === 'string' ? address : '', withReceived, sendsFrom))
      .filter((one): one is RecentEmail => one !== null)
      .sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
  } catch (error) {
    throw inTheirWords(error);
  }
}

/**
 * The ids of the newest email of each conversation `users.messages.list` answers,
 * in its order, at most `limit`: a conversation written in four times is listed once.
 */
export function sentIds(answer: unknown, limit: number): string[] {
  const { messages } = (answer ?? {}) as { messages?: unknown };
  const ids: string[] = [];
  const threads = new Set<string>();
  for (const one of Array.isArray(messages) ? (messages as unknown[]) : []) {
    const { id, threadId } = (one ?? {}) as { id?: unknown; threadId?: unknown };
    if (typeof id !== 'string' || !id || ids.includes(id)) continue;
    if (typeof threadId === 'string' && threadId) {
      if (threads.has(threadId)) continue;
      threads.add(threadId);
    }
    ids.push(id);
  }
  return ids.slice(0, limit);
}

/**
 * One listed email from a metadata read of it, or null for one that is gone, a
 * draft, in the bin or without a conversation or time: nothing a person sent
 * and can follow.
 */
export function sentEmailIn(answer: unknown, mailboxAddress: string, withReceived = false, sendsFrom: readonly string[] = []): RecentEmail | null {
  const message = answer as GmailMessage & { snippet?: unknown };
  if (!message || typeof message.id !== 'string' || typeof message.threadId !== 'string' || !message.threadId) return null;
  const labels = Array.isArray(message.labelIds) ? (message.labelIds as unknown[]) : [];
  const byYou = labels.includes(SENT);
  // Mail received is listed only where it is asked for: a received email is not one a person sent.
  if (!(byYou || withReceived) || labels.includes('DRAFT') || labels.includes('TRASH') || labels.includes('SPAM')) return null;
  const at = sentAt(message);
  if (at <= 0) return null;
  const subject = cutTo(oneLine(headerOf(message.payload, 'Subject') ?? ''), TITLE_LENGTH) || NO_SUBJECT;
  // The other person: whom a sent email went to, whom a received one came from.
  const to = recipientsIn(headerOf(message.payload, byYou ? 'To' : 'From'));
  return {
    conversationId: message.threadId,
    subject,
    to,
    sentAt: new Date(at).toISOString(),
    // The email itself, the newest sent of its conversation, rather than the conversation's first.
    link: conversationLink(message.id, mailboxAddress),
    excerpt: cutTo(oneLine(withoutQuotedText(unescaped(typeof message.snippet === 'string' ? message.snippet : ''))), EXCERPT_LENGTH),
    byYou,
    // Everyone on this email but you, as a conversation's are (issue 2169): the pick puts them on the Item.
    addresses: othersOn([message], mailboxAddress, sendsFrom),
  };
}

/**
 * Whom a To header names, as a person reads it: `"Steven Noels" <s@example.com>`
 * is Steven Noels, a bare address is itself, joined by commas. Null where empty.
 */
export function recipientsIn(header: string | null): string | null {
  if (!header) return null;
  // A group (`undisclosed-recipients:;`, `Team: a@x.com, b@x.com;`) is its members, if it names any.
  const group = /^[^:"<>,@;]+:([^;]*);$/.exec(header.trim());
  const names = (group ? group[1]! : header)
    // A comma inside quotes is part of a name, not a separator.
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((one) => {
      const named = /^\s*(.*?)\s*<([^>]*)>\s*$/.exec(one);
      const name = named ? named[1]!.replace(/^"(.*)"$/, '$1').trim() : '';
      return oneLine(name || (named ? named[2]! : one));
    })
    .filter(Boolean);
  return names.length > 0 ? cutTo(names.join(', '), TITLE_LENGTH) : null;
}

/** A snippet comes HTML-escaped. */
function unescaped(snippet: string): string {
  return snippet
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Why the list was not read, in words for the person - never the request's address. */
function inTheirWords(error: unknown): Error {
  if (error instanceof SignInLost) return new SourceError(error.message);
  if (error instanceof ChangeRefused) return new SourceError(`Gmail refused the request (${error.status})`, error.status);
  if (error instanceof NotAnswering) return new SourceError('Gmail did not answer. Try again in a moment.', error.status);
  if (error instanceof OutOfCalls) return new SourceError('Gmail could not be asked this time. Try again in a moment.');
  if (error instanceof SourceError) return error;
  return new SourceError('Gmail could not list the sent emails');
}
