/**
 * Reading what Graph answers. Pure: every function takes an answer already
 * parsed and says what it holds, so each branch is provable without a mailbox
 * (tests/unit/bringing-in-messages.test.ts). Every quirk these encode is in the
 * package README.
 */

/** The category a message has to carry to become an Item, when the connection follows the category. Fixed, by decision. */
export const COCKPIT_CATEGORY = 'Cockpit';

/** The two marks a connection can follow: Outlook's flag for follow-up, or the category called Cockpit. */
export type Mark = 'flag' | 'category';

/** Reads a stored choice as a mark: anything but the category is the flag, which is the one offered to start. */
export function markOf(choice: string | null): Mark {
  return choice === 'category' ? 'category' : 'flag';
}

/**
 * The longest a title or a sender may be: the host stores a title as given and
 * caps it here (`TITLE_LENGTH` in the shared contract, which a connector
 * package may not import). A longer one is cut, never refused.
 */
export const TITLE_LENGTH = 200;

/** How long the text of an Item may be: the host's cap on a description. */
const DESCRIPTION_LENGTH = 60_000;

/** What an Item from a message with no subject is called - Outlook's own words for it. */
export const NO_SUBJECT = '(no subject)';

/** What Graph says of a message the connector looks at when listing: where it is and what marks it carries. */
export const LIST_FIELDS = 'id,parentFolderId,flag,categories,conversationId';

/** What a message is read for in full. */
export const READ_FIELDS = `${LIST_FIELDS},subject,from,toRecipients,ccRecipients,body,webLink,receivedDateTime`;

/** The filter that asks Graph for messages carrying the mark - narrowing the listing, never trusted alone (`isMarked` decides). */
export function markFilter(mark: Mark): string {
  return mark === 'flag' ? `flag/flagStatus eq 'flagged'` : categoryFilter(COCKPIT_CATEGORY);
}

/** The filter that asks Graph for messages carrying one category, whatever its case (a quote in the name doubled, as OData writes one). */
export function categoryFilter(name: string): string {
  return `categories/any(c:c eq '${name.replace(/'/g, "''")}')`;
}

/** A category name as compared: Outlook compares them without regard to case. */
export function nameKey(name: string): string {
  return name.toLowerCase();
}

/** The names a connection following the category watches when nothing else is known: `Cockpit` alone. */
export const COCKPIT_ONLY: ReadonlySet<string> = new Set([nameKey(COCKPIT_CATEGORY)]);

/**
 * The names in the mailbox's category list, `GET /me/outlook/masterCategories`
 * - or null where the answer holds no list. Each as Outlook spells it.
 */
export function masterCategoriesIn(answer: unknown): string[] | null {
  const { value } = (answer ?? {}) as { value?: unknown };
  if (!Array.isArray(value)) return null;
  return value.flatMap((one: { displayName?: unknown } | null) =>
    typeof one?.displayName === 'string' && one.displayName.trim() ? [one.displayName] : [],
  );
}

interface GraphMessage {
  id?: unknown;
  conversationId?: unknown;
  isDraft?: unknown;
  bodyPreview?: unknown;
  parentFolderId?: unknown;
  flag?: { flagStatus?: unknown; dueDateTime?: { dateTime?: unknown; timeZone?: unknown } | null } | null;
  categories?: unknown;
  subject?: unknown;
  from?: { emailAddress?: { name?: unknown; address?: unknown } | null } | null;
  toRecipients?: unknown;
  ccRecipients?: unknown;
  body?: { contentType?: unknown; content?: unknown } | null;
  uniqueBody?: { contentType?: unknown; content?: unknown } | null;
  webLink?: unknown;
  receivedDateTime?: unknown;
}

/**
 * Whether a message, as Graph describes it, carries the mark: the flag set and
 * not complete, or one of the categories watched (`watched`, by `nameKey`:
 * `Cockpit` unless the run says more) - in any case, since Outlook compares
 * category names without regard to it.
 */
export function isMarked(message: unknown, mark: Mark, watched: ReadonlySet<string> = COCKPIT_ONLY): boolean {
  const { flag, categories } = (message ?? {}) as GraphMessage;
  if (mark === 'flag') return flag?.flagStatus === 'flagged';
  return Array.isArray(categories) && categories.some((one) => typeof one === 'string' && watched.has(nameKey(one)));
}

/** The names among a message's categories that are watched, as the message spells them. */
export function watchedAmong(categories: readonly string[], watched: ReadonlySet<string>): string[] {
  return categories.filter((one) => watched.has(nameKey(one)));
}

/**
 * The calendar day a flag is due, or null for a flag with no date. Graph gives
 * `flag.dueDateTime` as a `dateTimeTimeZone` (`{ dateTime: '2026-11-20T00:00:00.0000000', timeZone: 'UTC' }`);
 * the day is the date part of `dateTime` as written, in the zone it names,
 * with no conversion to anyone's zone (the package README says what is and is
 * not known of the shape). Only a flag that is still set (`flagged`) has one:
 * a completed or cleared flag keeps its date in Graph.
 */
export function flagDayOf(message: unknown): string | null {
  const { flag } = (message ?? {}) as GraphMessage;
  if (flag?.flagStatus !== 'flagged') return null;
  const written = flag.dueDateTime?.dateTime;
  const day = typeof written === 'string' ? /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(written)?.[1] : undefined;
  if (!day) return null;
  // A real calendar day: 2026-02-30 and 2026-13-01 are not.
  const parsed = new Date(`${day}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : null;
}

/** What a flag is set to for an Item opened or closed in Cockpit: the flag alone, nothing else of the message. */
export function flagChange(open: boolean): { flag: { flagStatus: 'flagged' | 'complete' } } {
  return { flag: { flagStatus: open ? 'flagged' : 'complete' } };
}

/**
 * A message's categories as Graph answers `$select=categories`, with the
 * version they were read at (`@odata.etag`) - or null where the answer names
 * no list. `version` is null where Graph gave none, and then nothing can be
 * written conditionally.
 */
export function categoriesIn(answer: unknown): { categories: string[]; version: string | null } | null {
  const { categories, '@odata.etag': etag } = (answer ?? {}) as Record<string, unknown>;
  if (!Array.isArray(categories)) return null;
  return {
    categories: categories.filter((one): one is string => typeof one === 'string'),
    version: typeof etag === 'string' && etag ? etag : null,
  };
}

/**
 * The category list a message should carry for its Item to be open or closed:
 * Cockpit added, or taken off in whatever case it was written, and every other
 * category kept in its order - or null where the list already says so and
 * nothing is to be written.
 */
export function categoryChange(categories: readonly string[], open: boolean): string[] | null {
  const isCockpit = (one: string) => one.toLowerCase() === COCKPIT_CATEGORY.toLowerCase();
  const holds = categories.some(isCockpit);
  if (holds === open) return null;
  return open ? [...categories, COCKPIT_CATEGORY] : categories.filter((one) => !isCockpit(one));
}

/**
 * The category list a message should carry once `names` are taken off it (every
 * other category kept in its order) - or null where it carries none of them.
 */
export function categoriesWithout(categories: readonly string[], names: ReadonlySet<string>): string[] | null {
  const kept = categories.filter((one) => !names.has(nameKey(one)));
  return kept.length === categories.length ? null : kept;
}

/**
 * The category list a message should carry once `names` are put on it (each
 * added at the end, as it is spelt here, unless the message holds it) - or null
 * where it carries them all.
 */
export function categoriesWith(categories: readonly string[], names: readonly string[]): string[] | null {
  const held = new Set(categories.map(nameKey));
  const missing: string[] = [];
  for (const one of names) {
    if (held.has(nameKey(one))) continue;
    held.add(nameKey(one));
    missing.push(one);
  }
  return missing.length === 0 ? null : [...categories, ...missing];
}

/** The id of the mailbox's Deleted Items folder, from `mailFolders/deleteditems` - or null where there is none. */
export function deletedItemsIn(answer: unknown): string | null {
  const { id } = (answer ?? {}) as { id?: unknown };
  return typeof id === 'string' && id ? id : null;
}

/**
 * One page of Graph's marked messages: the ids that carry the mark outside
 * Deleted Items, and where the next page is. A message in Deleted Items keeps
 * its flag and category, and no longer counts as marked.
 */
export function messagePage(
  answer: unknown,
  mark: Mark,
  deletedItems: string,
  watched: ReadonlySet<string> = COCKPIT_ONLY,
): {
  messageIds: string[];
  categories: Record<string, string[]>;
  conversations: Record<string, string>;
  /** The day each flagged message's flag is due, for the messages whose flag has one; none for a category. */
  dueDays: Record<string, string>;
  nextLink: string | null;
} {
  const { value, '@odata.nextLink': nextLink } = (answer ?? {}) as Record<string, unknown>;
  const marked = (Array.isArray(value) ? (value as GraphMessage[]) : []).filter(
    (one) => typeof one?.id === 'string' && one.id && one.parentFolderId !== deletedItems && isMarked(one, mark, watched),
  );
  return {
    messageIds: marked.map((one) => one.id as string),
    categories: Object.fromEntries(marked.map((one) => [one.id as string, categoryNames(one.categories)])),
    // A message Graph names no conversation for is its own: nothing else can be in it.
    conversations: Object.fromEntries(marked.map((one) => [one.id as string, conversationIdOf(one)])),
    dueDays:
      mark === 'flag'
        ? Object.fromEntries(
            marked.flatMap((one) => {
              const day = flagDayOf(one);
              return day ? [[one.id as string, day]] : [];
            }),
          )
        : {},
    nextLink: typeof nextLink === 'string' && nextLink ? nextLink : null,
  };
}

function conversationIdOf(message: GraphMessage): string {
  return typeof message.conversationId === 'string' && message.conversationId ? message.conversationId : `alone:${String(message.id)}`;
}

/** Every category name a message carries, as Graph lists them. */
function categoryNames(categories: unknown): string[] {
  return Array.isArray(categories) ? categories.filter((one): one is string => typeof one === 'string') : [];
}

/**
 * What a message's categories report as its Item's names: all of them, but
 * Cockpit left out where the connection follows that category, since it is
 * the mark rather than a name (issue 1146).
 */
export function namesOf(categories: readonly string[], mark: Mark): string[] {
  if (mark === 'flag') return [...categories];
  return categories.filter((one) => one.toLowerCase() !== COCKPIT_CATEGORY.toLowerCase());
}

/** What a message brings in as its Item. */
export interface OutlookMessage {
  readonly messageId: string;
  /** The subject, or what says there is none. */
  readonly title: string;
  /** The plain text of the message, a phone's signature removed - never empty, the title standing in where it is. */
  readonly text: string;
  /** Whether the message had no words of its own, so `text` is only the title standing in. */
  readonly titleIsAll: boolean;
  /** Who sent it: the name, or the address where it gives none. */
  readonly sender: string | null;
  /** Where Outlook on the web shows the message. */
  readonly link: string;
  readonly receivedAt: string | null;
  /** Every category it carries, the mark among them where it is one. */
  readonly categories: string[];
  /** The conversation it is in. */
  readonly conversationId: string;
  /** Who wrote it, by address, lower-case; null where it names no address. */
  readonly fromAddress: string | null;
  /** Whom it went To and Cc, by address, lower-case. */
  readonly recipients: string[];
}

/**
 * A message as Graph answers it in full, made into what its Item says - or
 * null for one that is not marked any more (it was unmarked or moved to
 * Deleted Items between the listing and this read), or has no id.
 */
export function messageFrom(
  answer: unknown,
  mark: Mark,
  deletedItems: string,
  watched: ReadonlySet<string> = COCKPIT_ONLY,
): OutlookMessage | null {
  const message = (answer ?? {}) as GraphMessage;
  if (typeof message.id !== 'string' || !message.id) return null;
  if (message.parentFolderId === deletedItems || !isMarked(message, mark, watched)) return null;

  const title = cutTo(oneLine(typeof message.subject === 'string' ? message.subject : ''), TITLE_LENGTH) || NO_SUBJECT;
  // The mail app's own lines go before the cut, so one past the limit never survives it.
  const words = cutTo(withoutPhoneSignature(bodyText(message.body)).trim(), DESCRIPTION_LENGTH);
  const received = typeof message.receivedDateTime === 'string' ? Date.parse(message.receivedDateTime) : NaN;
  return {
    messageId: message.id,
    title,
    text: words || title,
    titleIsAll: !words,
    sender: senderIn(message.from),
    link:
      typeof message.webLink === 'string' && message.webLink
        ? message.webLink
        : `https://outlook.office.com/mail/deeplink/read/${encodeURIComponent(message.id)}`,
    receivedAt: Number.isFinite(received) ? new Date(received).toISOString() : null,
    categories: categoryNames(message.categories),
    conversationId: conversationIdOf(message),
    fromAddress: addressesIn([message.from])[0] ?? null,
    recipients: [...addressesIn(message.toRecipients), ...addressesIn(message.ccRecipients)],
  };
}

/**
 * What one message adds to its conversation, as Graph answers
 * `GET /me/messages/{id}?$select=uniqueBody` (the part of the body that is
 * unique to the message): plain text, with any earlier email it still quotes
 * cut off (issue 1731). Null where the answer holds no body or no words, so the caller can
 * fall back on the message's preview.
 */
export function uniqueTextOf(answer: unknown): string | null {
  const { uniqueBody } = (answer ?? {}) as GraphMessage;
  if (typeof uniqueBody?.content !== 'string') return null;
  return withoutQuotedText(bodyText(uniqueBody).trim()).trim() || null;
}

/**
 * The words a draft holds above any earlier email it quotes ("Mail follow-up: a
 * Claude draft looks like any other and cannot be redone…", issue 1732): its
 * `uniqueBody` as text, whole - nothing cut, so words added anywhere in it
 * count. Null where Graph answers no unique body.
 */
export function draftWordsOf(answer: unknown): string | null {
  const { uniqueBody } = (answer ?? {}) as GraphMessage;
  return typeof uniqueBody?.content === 'string' ? bodyText(uniqueBody) : null;
}

/** The name in a From, or its address where it gives none. */
function senderIn(from: GraphMessage['from']): string | null {
  const { name, address } = from?.emailAddress ?? {};
  const who = oneLine(typeof name === 'string' && name.trim() ? name : typeof address === 'string' ? address : '');
  return who ? cutTo(who, TITLE_LENGTH) : null;
}

/** A body as plain text: as it came where it is text, with its tags taken out where it is HTML. */
function bodyText(body: GraphMessage['body']): string {
  const content = typeof body?.content === 'string' ? body.content : '';
  if (typeof body?.contentType === 'string' && body.contentType.toLowerCase() === 'html') return plainTextOf(content);
  return content.replace(/\r\n?/g, '\n');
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
 * Where an earlier email quoted below a reply starts: a line of underscores
 * (Outlook's separator), a `From:`/`Van:` header followed by its
 * `Sent:`/`Verzonden:`, Gmail's `On … wrote:` / `Op … schreef …:`, or a line
 * starting `>`. Each holds in text already on one line, as Graph's
 * `bodyPreview` is, but the `>` line, which only a line can start.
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
 * what the message itself adds, as its excerpt shows it ("Conversation
 * follow-up: Open, previews, drafts and Check now misbehave on real Gmail and
 * Outlook mailboxes", issue 1720). A message that is nothing but a quote is
 * kept whole, so the row still says something.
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

/**
 * **A conversation an Item follows is filed under `conversation:` and its id.**
 * An Item made of one flagged message before conversations were followed is
 * filed under that message's id, which a prefix tells from it: those keep
 * working as they did and never follow anything.
 */
export const CONVERSATION_PREFIX = 'conversation:';

export function conversationKey(conversationId: string): string {
  return `${CONVERSATION_PREFIX}${conversationId}`;
}

/** The conversation an Item's source id names, or null for an Item made of one message. */
export function conversationIdIn(sourceId: string): string | null {
  return sourceId.startsWith(CONVERSATION_PREFIX) ? sourceId.slice(CONVERSATION_PREFIX.length) : null;
}

/**
 * What is asked of a message to place it in a conversation, or to report it as
 * a turn of one: its To and Cc among it, which say who else is on it (issue
 * 1760). Bcc is not asked: a copy received never names it.
 */
export const TURN_FIELDS =
  'id,conversationId,parentFolderId,subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,isDraft,webLink,flag';

/** One message of a conversation or of the mailbox's recent mail, as a turn would carry it. */
export interface MailTurn {
  readonly messageId: string;
  readonly conversationId: string;
  /** Yours where it sits in Sent Items or its sender is an address of yours (`asYours`); theirs otherwise. */
  readonly by: 'you' | 'them';
  readonly from: string | null;
  readonly at: string;
  readonly excerpt: string;
  /** Its subject on one line, cut as a title is; empty where it has none. */
  readonly subject: string;
  readonly link: string | null;
  /** Whether it sits in Sent Items. */
  readonly inSentItems: boolean;
  /** Its sender's address as compared (`addressKey`), or null where it names none. */
  readonly fromAddress: string | null;
  /** The addresses it was sent To and Cc, as compared. */
  readonly recipients: readonly string[];
}

/** An address as compared: trimmed, and without regard to case, as mail delivers it. */
export function addressKey(address: string): string {
  return address.trim().toLowerCase();
}

/**
 * The addresses the mailbox sends from that these messages show: the sender of
 * each one in Sent Items (issue 1760). Learned from the mail, so no permission
 * beyond reading it is needed; a conversation you never sent from teaches none.
 */
export function sendFromAddresses(turns: readonly MailTurn[]): string[] {
  return [...new Set(turns.flatMap((one) => (one.inSentItems && one.fromAddress ? [one.fromAddress] : [])))];
}

/** The addresses that count as you: those the mailbox sends from, and your Cockpit alias where one is set. */
export function addressesOfYours(alias: string | null, sendFrom: Iterable<string>): Set<string> {
  const yours = new Set([...sendFrom].map(addressKey));
  if (alias && alias.trim()) yours.add(addressKey(alias));
  return yours;
}

/**
 * The messages with who wrote each read again (issue 1760): **yours where it
 * sits in Sent Items, or was sent from an address of yours**, so the alias's
 * copy of a mail you sent, delivered to your Inbox, is yours too; theirs
 * otherwise. Pure.
 */
export function asYours(turns: readonly MailTurn[], yours: ReadonlySet<string>): MailTurn[] {
  return turns.map((one) => {
    const by = one.inSentItems || (one.fromAddress !== null && yours.has(one.fromAddress)) ? 'you' : 'them';
    return by === one.by ? one : { ...one, by };
  });
}

/**
 * Whether anyone but you is on these messages: a sender, To or Cc recipient
 * whose address is not among yours (issue 1760). A mail to your alias alone is
 * then a note; Bcc'ing the alias leaves it off the recipients, so the others
 * named are on it. Pure.
 */
export function othersOn(turns: readonly MailTurn[], yours: ReadonlySet<string>): boolean {
  return turns.some((one) =>
    [...(one.fromAddress === null ? [] : [one.fromAddress]), ...one.recipients].some((address) => !yours.has(address)),
  );
}

/**
 * Everyone on these messages but you, by address, in the order first named, each once ("Inbox filing suggestions: an Outlook
 * email, and one picked in Follow an email…, bring no addresses…", issue 2169): who wrote each, then whom it went To and Cc.
 * **Yours** are the addresses `addressesOfYours` gives, as `othersOn` reads them, so the Cockpit alias is left out; a person
 * named with no address is no address. Bcc is never on a copy received. Pure.
 */
export function addressesOnOthers(turns: readonly Pick<MailTurn, 'fromAddress' | 'recipients'>[], yours: ReadonlySet<string>): string[] {
  const others: string[] = [];
  for (const one of turns) {
    for (const address of [...(one.fromAddress === null ? [] : [one.fromAddress]), ...one.recipients]) {
      if (!yours.has(address) && !others.includes(address)) others.push(address);
    }
  }
  return others;
}

/** The addresses in a To or Cc list, as compared. */
export function addressesIn(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((one: { emailAddress?: { address?: unknown } | null } | null) => {
    const address = one?.emailAddress?.address;
    return typeof address === 'string' && address.trim() ? [addressKey(address)] : [];
  });
}

/**
 * One page of messages read for their turns: those that are sent (not drafts)
 * and not in Deleted Items, with `by` = `you` for Sent Items - which `asYours`
 * reads again once the addresses of yours are known. Pure.
 */
export function turnPage(
  answer: unknown,
  folders: { sentItems: string; deletedItems: string },
): { turns: MailTurn[]; nextLink: string | null } {
  const { value, '@odata.nextLink': nextLink } = (answer ?? {}) as Record<string, unknown>;
  const turns: MailTurn[] = [];
  for (const one of Array.isArray(value) ? (value as GraphMessage[]) : []) {
    if (typeof one?.id !== 'string' || !one.id || one.isDraft === true || one.parentFolderId === folders.deletedItems) continue;
    const at = typeof one.receivedDateTime === 'string' ? Date.parse(one.receivedDateTime) : NaN;
    if (!Number.isFinite(at)) continue;
    const inSent = one.parentFolderId === folders.sentItems;
    const address = one.from?.emailAddress?.address;
    turns.push({
      messageId: one.id,
      conversationId: conversationIdOf(one),
      by: inSent ? 'you' : 'them',
      from: senderIn(one.from),
      at: new Date(at).toISOString(),
      excerpt: cutTo(oneLine(withoutQuotedText(typeof one.bodyPreview === 'string' ? one.bodyPreview : '')), 280),
      subject: cutTo(oneLine(typeof one.subject === 'string' ? one.subject : ''), TITLE_LENGTH),
      link: typeof one.webLink === 'string' && one.webLink ? one.webLink : null,
      inSentItems: inSent,
      fromAddress: typeof address === 'string' && address.trim() ? addressKey(address) : null,
      recipients: [...addressesIn(one.toRecipients), ...addressesIn(one.ccRecipients)],
    });
  }
  return { turns, nextLink: typeof nextLink === 'string' && nextLink ? nextLink : null };
}
