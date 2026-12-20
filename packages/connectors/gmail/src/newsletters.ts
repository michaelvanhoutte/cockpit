import {
  SourceError,
  type NewsletterContent,
  type NewsletterEmail,
  type NewsletterMarked,
  type NewsletterPage,
  type NewsletterQuestion,
  type OnDemandHost,
} from '@cockpit/connector-sdk';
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
import { NO_SUBJECT, TITLE_LENGTH, bodyParts, conversationLink, cutTo, emailPage, headerOf, oneLine, sentAt, type GmailMessage } from './messages.js';

/**
 * Newsletters, for the reading digest ("Reading digest: there is nowhere to say what to read…", issue 2445): which emails of a
 * period carry an unsubscribe header, and what one email holds. Both are asked on demand, outside the regular check, with a
 * budget of their own.
 *
 * Gmail has no search for a header, so `users.messages.list` finds the emails of the period (leaving out sent mail and drafts, and
 * the bin and spam as it always does) and each is then read once in `metadata` format, which carries the headers asked for and no
 * body (https://developers.google.com/gmail/api/reference/rest/v1/users.messages/get). **Mail without the header never leaves
 * this file**: it is counted as looked at and nothing else.
 */

/** How many emails one page looks at, which is one step of the host's look. */
export const EMAILS_PER_STEP = 200;

/** How many reads of Gmail are made at once, so a step does not meet the limit per user and second. */
const READS_AT_ONCE = 4;

/** The calls one step may spend: a refresh, the address where no check saved it, the list, and one read for each email. */
const CALLS_PER_STEP = EMAILS_PER_STEP + 10;

/** The calls reading one email may spend: a refresh and the read. */
const CALLS_PER_READ = 3;

/** The headers a look is built from: who sent it, what it is called and whether it can be unsubscribed from. */
const LOOKED_AT = ['From', 'Subject', 'List-Unsubscribe'];

export async function listGmailNewsletters(host: OnDemandHost, config: GmailConnectorConfig, question: NewsletterQuestion): Promise<NewsletterPage> {
  try {
    const credential = credentialIn(await host.getCredentials());
    if (!credential) throw new SignInLost(SIGN_IN_UNREADABLE);
    const mailbox = new Mailbox(host, config, credential, { left: CALLS_PER_STEP });
    const search = `after:${seconds(question.after)} before:${seconds(question.before)} -in:sent -in:drafts`;
    const asked = new URLSearchParams({ q: search, maxResults: String(EMAILS_PER_STEP) });
    if (question.page) asked.set('pageToken', question.page);
    // Asked first, alone: the first call settles the access token the reads then share.
    const listed = emailPage(await mailbox.get(`messages?${asked}`));
    if (listed.emails.length === 0) return { emails: [], looked: 0, next: listed.nextPageToken };
    const saved = (await host.getState()) as { address?: unknown } | null;
    const address =
      typeof saved?.address === 'string' && saved.address
        ? saved.address
        : (((await mailbox.get('profile')) as { emailAddress?: unknown } | null)?.emailAddress ?? '');
    const query = new URLSearchParams({ format: 'metadata' });
    for (const name of LOOKED_AT) query.append('metadataHeaders', name);
    const read = await atMost(READS_AT_ONCE, listed.emails, (email) => mailbox.get(`messages/${encodeURIComponent(email.id)}?${query}`));
    const emails = read.map((answer) => newsletterEmailIn(answer, typeof address === 'string' ? address : '')).filter((one): one is NewsletterEmail => one !== null);
    return { emails, looked: listed.emails.length, next: listed.nextPageToken };
  } catch (error) {
    throw inTheirWords(error, 'Gmail could not be looked through for newsletters');
  }
}

/**
 * What one email holds: its HTML part and its plain-text part, as written, one of them null where it has none. Null for an
 * email that is gone. Read in `full` format, so its body comes with it.
 */
export async function readGmailNewsletter(host: OnDemandHost, config: GmailConnectorConfig, id: string): Promise<NewsletterContent | null> {
  try {
    const credential = credentialIn(await host.getCredentials());
    if (!credential) throw new SignInLost(SIGN_IN_UNREADABLE);
    const mailbox = new Mailbox(host, config, credential, { left: CALLS_PER_READ });
    const answer = (await mailbox.get(`messages/${encodeURIComponent(id)}?format=full`)) as GmailMessage | null;
    if (!answer || typeof answer.id !== 'string') return null;
    return bodyParts(answer.payload);
  } catch (error) {
    throw inTheirWords(error, 'Gmail could not be read for a newsletter');
  }
}

/**
 * Takes UNREAD off each email named, that email alone and not its conversation, at most four at once, and says for each whether
 * that is done, to be tried later or refused ('Reading digest: nothing reads the newsletters you added…', issue 2446). An email
 * Gmail no longer has counts as done. A refusal asking again will not change is refused; a reply that is not one (busy, down,
 * out of calls) leaves it for later. Only a sign-in Google no longer accepts fails the whole step, since nothing can be asked.
 * It changes no label but UNREAD, and nothing a followed conversation is read by.
 */
export async function markGmailNewslettersRead(host: OnDemandHost, config: GmailConnectorConfig, ids: readonly string[]): Promise<Record<string, NewsletterMarked>> {
  const marked: Record<string, NewsletterMarked> = {};
  if (ids.length === 0) return marked;
  try {
    const credential = credentialIn(await host.getCredentials());
    if (!credential) throw new SignInLost(SIGN_IN_UNREADABLE);
    const mailbox = new Mailbox(host, config, credential, { left: ids.length + 5 });
    await atMost(READS_AT_ONCE, ids, async (id) => {
      try {
        // A 404 is an email that is gone, which is as good as read.
        await mailbox.post(`messages/${encodeURIComponent(id)}/modify`, { removeLabelIds: ['UNREAD'] });
        marked[id] = 'done';
      } catch (error) {
        if (error instanceof SignInLost) throw error;
        marked[id] = error instanceof ChangeRefused ? 'refused' : 'later';
      }
    });
    return marked;
  } catch (error) {
    throw inTheirWords(error, 'Gmail could not be asked to mark mail as read');
  }
}

/**
 * One email of a look from a metadata read of it, or null where it is gone, has no time, is a draft, sent or in the bin, or
 * **carries no unsubscribe header**: nothing a newsletter is. The sender's name is empty where it gave none, and the address is
 * as Gmail wrote it, which the host compares without regard to capitals.
 */
export function newsletterEmailIn(answer: unknown, mailboxAddress: string): NewsletterEmail | null {
  const message = answer as GmailMessage;
  if (!message || typeof message.id !== 'string' || !message.id) return null;
  const labels = Array.isArray(message.labelIds) ? (message.labelIds as unknown[]) : [];
  if (labels.includes('DRAFT') || labels.includes('SENT') || labels.includes('TRASH') || labels.includes('SPAM')) return null;
  const unsubscribe = headerOf(message.payload, 'List-Unsubscribe');
  if (unsubscribe === null || unsubscribe.trim() === '') return null;
  const at = sentAt(message);
  if (at <= 0) return null;
  const sender = senderOf(headerOf(message.payload, 'From'));
  if (sender === null) return null;
  return {
    id: message.id,
    name: sender.name,
    address: sender.address,
    subject: cutTo(oneLine(headerOf(message.payload, 'Subject') ?? ''), TITLE_LENGTH) || NO_SUBJECT,
    at: new Date(at).toISOString(),
    link: conversationLink(message.id, mailboxAddress),
  };
}

/** Who a From header names: `Data Notes <news@example.com>` is that name and address, a bare address has no name. Null where it names no address. */
export function senderOf(from: string | null): { name: string; address: string } | null {
  if (!from) return null;
  const named = /^\s*(.*?)\s*<([^>]*)>\s*$/.exec(from);
  const address = oneLine(named ? named[2]! : from);
  if (!address.includes('@')) return null;
  const name = named ? oneLine(named[1]!.replace(/^"(.*)"$/, '$1')) : '';
  return { name: cutTo(name, TITLE_LENGTH), address };
}

/** Gmail's `after:` and `before:` take whole epoch seconds. */
function seconds(instant: string): number {
  return Math.floor(Date.parse(instant) / 1000);
}

/** `read` over every item, at most `size` at once, the answers in the order of the items. */
async function atMost<T, R>(size: number, items: readonly T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const answers: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const at = next++;
      if (at >= items.length) return;
      answers[at] = await read(items[at]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return answers;
}

/** Why Gmail was not asked or answered, in words for the person: never the request's address, and never a sender or a subject. */
function inTheirWords(error: unknown, otherwise: string): Error {
  if (error instanceof SignInLost) return new SourceError(error.message);
  if (error instanceof ChangeRefused) return new SourceError(`Gmail refused the request (${error.status})`, error.status);
  if (error instanceof NotAnswering) return new SourceError('Gmail did not answer. Try again in a moment.', error.status);
  if (error instanceof OutOfCalls) return new SourceError('Gmail could not be asked this time. Try again in a moment.');
  if (error instanceof SourceError) return error;
  return new SourceError(otherwise);
}
