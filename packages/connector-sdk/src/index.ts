import type { Item, PhoneLinkDeclaration } from '@cockpit/shared';

/**
 * The connector SPI (architecture §6.2). Two-sided contract:
 * - a connector package implements `Connector` and may import ONLY this SDK;
 * - the host (apps/api) implements `ConnectorHost` and knows connectors only
 *   as a list of registrations in one composition-root file.
 *
 * Interface test for any addition here: would this method exist if one
 * particular source didn't? If not, it stays inside that connector.
 */

/**
 * The error a connector throws when its source answered badly or not at all
 * ("Show the source's HTTP status on a connection's failed check", issue
 * 1142). The host records `status` beside the message on the failed check's
 * line in the connection's history; an error without one shows its message
 * alone. Connectors fetch their sources directly, so the host sees a status no
 * other way.
 *
 * **The message holds no credential, header or request URL**: it is shown to
 * the person and kept in the history, and the connector, not the host, chooses
 * its words - no URL, path or query, and none of the fetch's own error text,
 * which can carry the address.
 */
export class SourceError extends Error {
  /** The HTTP status the source answered; absent where it never answered (a network failure). */
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/**
 * What a connector throws for a delivery that can never be filed, however often
 * the source sends it again (a text with no words in it): the host writes the
 * *Failed* line of the connection the delivery was attributed to, exactly as for
 * any other `SourceError`, and then answers with `response` instead of letting
 * the error out, so the source is not told to retry what will fail the same way.
 * Thrown before attribution it writes no line, as any error would not.
 */
export class RefusedDelivery extends SourceError {
  readonly response: Response;

  constructor(message: string, response: Response) {
    super(message);
    this.response = response;
  }
}

export interface ConnectorManifest {
  id: string;
  displayName: string;
  /**
   * What one Item the source made is called on screen, where the source's own
   * name does not read as one; no connector carried today sets it. Absent:
   * `displayName`. The Connections window keeps naming the source by
   * `displayName`.
   */
  itemSourceName?: string;
  /**
   * The addresses of the source's own messages, each a web host and the start
   * of its path ("Open Items captured with a pasted Teams message link in
   * Teams", issue 1738). An Item with no link of its own that carries one in
   * its text is offered Open in this source at it; the app matches only what
   * connectors declare here and names none. Absent: the source has none.
   */
  messageLinks?: readonly { host: string; pathStart: string }[];
  /**
   * How the source's own website wants an address on a phone, where the address
   * stored with an Item opens only its inbox there ("Open a Gmail Item at its
   * email on a phone", issue 1837). The app builds it for a phone and names no
   * connector: `https://<host><path>` with the mailbox the stored link names
   * under `mailboxParam`, then `#` and `conversationFragment` or
   * `draftsFragment`; a conversation id follows the first, as one encoded path
   * segment. `notAConversationPrefix` starts a source id that names one email,
   * which that website cannot open. Absent: the stored link opens everywhere.
   */
  phoneLink?: PhoneLinkDeclaration;
  /**
   * Declared where the title of an Item the source makes is the subject its
   * sender gave it, an email's: `whenNone` is the title it carries where the
   * sender gave none ("Mail Items: an email whose only text is a phone
   * signature is titled with that signature…", issue 1836). The clean-up then
   * reads that title as the subject, marked, ahead of the note, while the texts
   * are not settled and still the arrival ones - and reads none for `whenNone`.
   * The app reads this and names no source. Absent: the title is no subject.
   */
  titleIsSubject?: { whenNone: string };
  /**
   * Whether an Item a push files belongs to the Workspace of the connection it
   * arrived on. Absent is yes, as for every pushed Item so far. `false`: the
   * host captures it on *Any workspace*, and that Workspace is only where it
   * was captured from, as the Car view's captures are, because the source says
   * nothing of where a note belongs.
   */
  pushDecidesWorkspace?: boolean;
  /** What the source's card in the Connections window says it does. */
  cardText: string;
  /**
   * The one choice a connection makes, asked of the person before the sign-in
   * starts and changeable later without signing in again ("Ask a connection's
   * one choice on connecting, and change it later", issue 942). Absent: nothing
   * is asked and Connect leaves for the source at once.
   */
  choice?: ConnectionChoice;
  /**
   * Whether the connector reports the names a person gave an Item at the
   * source (`SourceItem.names`, `ConnectorHost.reportNames`), and how the
   * Connections window speaks of them: `noun` is what the source calls one,
   * for its tick box *File it on the panel named after its …*, and
   * `example` how it speaks of an Item carrying one, before the name itself,
   * for the line under it (*a message with the category*). Absent: the window
   * offers no such box, and the host files nothing by name.
   *
   * `byDashboard` declares that a name may also qualify a Panel by the
   * Dashboard it lives on, `Dashboard-Panel` or nested `Dashboard/Panel` ("File Outlook mail on a
   * dashboard-panel category", issue 1198). Absent: a name is a Panel's own
   * name only. The host reads this, never which connector it is.
   *
   * `filesAlways` declares that the connection files by name whatever its
   * stored tick box says, in every choice it offers ("Connecting mail: a Gmail
   * connection following labels brings in labels that name a Panel", issue
   * 2209). Absent: only while the box is ticked.
   *
   * `help` is one faint line the connection card says under its chips, for a
   * source whose names must be set in the source itself (issue 2211). Absent: no line.
   */
  names?: { noun: string; example: string; byDashboard?: boolean; filesAlways?: boolean; help?: string };
  /**
   * Whether connecting and *Change…* ask for your Cockpit alias on the mailbox
   * ("Outlook capture: a mail you Cc to your Cockpit alias arrives To do…",
   * issue 1760): an address of yours the host keeps on the connection and hands
   * a run as `ConnectorHost.ownAlias`. Absent is no.
   */
  asksOwnAlias?: boolean;
  /** Whether the source can push (webhooks) in addition to being pulled. */
  supportsPush: boolean;
  /**
   * Whether the source mirrors an Item's open state: a person marking the
   * Item done or dismissing it closes it at the source, and reopening it
   * opens it there again (`OpenStateWanted`). Absent is no.
   */
  mirrorsOpenState?: boolean;
  /**
   * Whether Cockpit pulls from the source: the host then runs `sync` for each
   * connection about every five minutes, one run at a time. Absent is no, so
   * a source that is only pushed to is never woken for nothing.
   */
  pulled?: boolean;
  /**
   * Whether an Item can start a conversation here, and under which of the
   * connection's choices: the values its `choice` options take under which
   * `makeDraft` makes a draft whose conversation the connection then reads
   * turns for ("Email… makes a Gmail draft the Item then follows", issue
   * 1708). Absent: no Item starts one, and *Email…* is not offered.
   */
  startsConversations?: { underChoices: readonly string[] };
  /**
   * Whether the source can say which emails of a period carry an unsubscribe header, and what one email holds
   * (`listNewsletterEmails` and `readNewsletterEmail`; "Reading digest: there is nowhere to say what to read…", issue
   * 2445). The page, the job and the store ask this and never which connector it is. Absent is no.
   */
  readsNewsletters?: boolean;
  auth: OAuthDescriptor | { kind: 'none' };
}

/**
 * What a connector asks of a person once per connection: a question and the
 * options that answer it, each a value the connector keeps and the label the
 * Connections window shows. The host stores the value as given and never reads
 * it; only a value among the options is ever stored.
 */
export interface ConnectionChoice {
  /** What the window asks, e.g. "Bring in conversations". */
  question: string;
  /** At least one; the first is the one offered to start. */
  options: readonly {
    value: string;
    label: string;
    /** What a complete listing under this option counts, said after the number (*flagged*, *with category Cockpit*); absent: a history line gives no count for it. */
    listed?: string;
  }[];
  /** One faint line under the options, saying what they leave out (*Importance and other categories don't bring mail in.*); absent: no line. */
  note?: string;
  /**
   * For a connector whose two options are a mark and the names that sort mail
   * ("Connecting mail: Connect asks the mark in words a newcomer can't follow",
   * issue 2211): the window draws them as two pictured cards instead of a row
   * of buttons, and the connection card names the option held in the same
   * words. Each `value` is one of `options`. The app reads this and names no
   * source. Absent: the options are drawn as buttons.
   */
  modes?: {
    /** Mail the person marks (a star, a flag); the card picked to start. */
    mark: {
      value: string;
      /** The mark as the source says it (*star*, *flag*). */
      word: string;
      /** A marked mail, said after *not* (*starred*, *flagged*). */
      marked: string;
      /** How the window draws the mark. */
      drawn: 'star' | 'flag';
      /** The card's title and the connection card's chip (*Mail you star*). */
      title: string;
      /** The line under the title (*If you use labels to sort your mail*). */
      fits: string;
    };
    /** Mail carrying a name that names a Panel. */
    name: {
      value: string;
      /** What the source calls the name (*label*, *category*). */
      word: string;
      /** How the window draws the name: a grey chip or a coloured tag. */
      drawn: 'chip' | 'tag';
      title: string;
      fits: string;
    };
  };
}

/**
 * A connector's description of its own sign-in: enough for the host to run the
 * whole dance for it, from the redirect to the sealed credential
 * ("Connect and disconnect a source through one generic sign-in flow", issue
 * 892). The host sends the browser away with PKCE, spends the code, seals the
 * token response as the source issued it and stores the connection; the one
 * step it cannot do for a source is name the account, which is
 * `Connector.accountFrom`.
 *
 * Data only, so a manifest can be listed and compared without running
 * anything. Which settings hold the client is named here and read by the host,
 * so a connector never sees a secret it was not handed.
 */
export interface OAuthDescriptor {
  kind: 'oauth2';
  /**
   * Where the source answers: an issuer whose discovery document names its
   * endpoints and signing keys - the host then also verifies the identity
   * token in the reply and hands its claims to `accountFrom` - or fixed
   * authorization and token URLs, for a source with neither, where the claims
   * are `null` and the token response is all there is to read.
   */
  endpoints: { issuer: string } | { authorizationUrl: string; tokenUrl: string };
  scopes: string[];
  /**
   * Permissions asked in tiers, highest first ("Read pasted Teams links:
   * connecting Teams asks for no read permission", issue 1754): the host asks
   * the first tier's scopes and, where the source answers that an administrator
   * must approve one of them, asks the next. Any other refusal (cancelled,
   * failed) ends the connect, and so does one at the last tier. Each tier
   * names the codes (`PermissionDescriptor.code`) it grants, which the host
   * stores on the connection as it got them. Absent: `scopes` is asked once.
   * When present, `scopes` is what a connection holding no tier is described
   * by and is not asked.
   */
  tiers?: { scopes: string[]; grants: string[] }[];
  /**
   * What a connection says about each code the tiers grant, in the order the
   * card says them: `granted` where the connection holds the code, `withheld`
   * where it holds another and not this one. Neither is said for a connection
   * that holds none. Data, so the card can say it without the connector
   * running.
   */
  permissions?: PermissionDescriptor[];
  /** The names of the environment settings holding the client the source issued this Cockpit. */
  clientSettings: { id: string; secret: string };
  /**
   * Further parameters the source's authorization request is sent with, as the
   * source documents them (an offline-access request, a forced consent
   * screen). Added to the redirect as given; the parameters that make the
   * request this Cockpit's own (client, redirect address, scope, state, nonce,
   * PKCE) cannot be replaced by it. Absent: the request is the plain one.
   */
  authorizationParams?: Record<string, string>;
  /**
   * The reasons `accountFrom` may refuse a grant for, each a code mapped to the
   * sentence the Connections window shows the person. Data, so the window can
   * show a reason without the connector running; a code not listed here is
   * shown as a plain refusal.
   */
  refusals?: Record<string, string>;
}

/** One permission an `OAuthDescriptor`'s tiers may grant, and the sentences a connection says about it. */
export interface PermissionDescriptor {
  code: string;
  /** Said where the connection holds the code; absent: nothing is said for it. */
  granted?: string;
  /** Said where the connection holds another code and not this one; absent: nothing is said. */
  withheld?: string;
}

/**
 * What `Connector.accountFrom` answers for a grant it will not accept: one of
 * the codes the sign-in description lists under `refusals`. The host then
 * stores nothing and the Connections window says why.
 */
export interface SignInRefused {
  refused: string;
}

/** What the host hands `Connector.accountFrom` once the source has answered a sign-in. */
export interface SignInReply {
  /**
   * The claims of the identity token, after the host has checked its signature,
   * issuer, audience, expiry and the nonce this sign-in sent. `null` for a
   * source with fixed URLs, which has no identity token to check.
   */
  claims: Record<string, unknown> | null;
  /** The token response as the source answered it. */
  tokenResponse: Record<string, unknown>;
}

/**
 * Who a sign-in connected, in the source's own terms. `key` is the whole of
 * what makes connecting the same account twice a refresh rather than a second
 * connection, and is the same key a push names the account by (`PushHost`).
 */
export interface ConnectedAccountIdentity {
  key: string;
  /** What the connection is called in the list of connections. */
  displayName: string;
}

/**
 * What a connector is allowed to produce for an Item: the source-owned slice,
 * plus the two texts a source only ever *seeds*. `capturedMessage` is written
 * once when the Item is made and `title` is app-owned from that moment on
 * (architecture, "Schema conventions"), so a later sync proposing either
 * changes nothing already stored - which is what lets somebody rename an Item
 * and keep the name. App-owned fields (status, focus, associations, ...) are
 * never a connector's business; the host merges these into full Items per the
 * reconciliation rule.
 */
export type SourceItem = Pick<
  Item,
  | 'sourceId'
  | 'sourceLink'
  | 'sender'
  | 'sourceTimestamp'
  | 'capturedMessage'
> & {
  /**
   * The Item's title where the source has one; with none, the host titles it
   * from the message as any capture is. The host stores it
   * as given, so it is a single line, trimmed and no longer than `TITLE_LENGTH`.
   */
  title?: string;
  /**
   * True where the title is all the source said of this Item - an email whose
   * text was only what its mail app adds. Honoured for a pulled connector's
   * Items only: the push host ignores it. The host files it with its texts
   * settled, so the clean-up never rewrites the title and still reads the
   * priority, due date and place the title states. Absent: the host's usual
   * clean-up runs.
   */
  titleIsAll?: true;
  /**
   * Which choice the connection followed when the source brought this in, for
   * a connector whose connection follows one (what to list, which folder).
   * Stored on the Item's link when it is first made and never changed, so a
   * `CompleteListing` under that choice can close the Item and one under
   * another choice cannot. Absent: no listing ever closes it.
   */
  choice?: string;
  /**
   * The names a person gave this Item at the source, whole, for a connector
   * whose manifest declares `names`: the source's own spelling, the mark the
   * connection follows left out. The host keeps them on the Item's link and,
   * where the connection is set to, files the Item on the Panel each names.
   * Absent: nothing is known of its names.
   */
  names?: readonly string[];
  /**
   * The mark the connection follows, in the source's own spelling, where this
   * Item carries it among its names and the connector left it out of `names`
   * (Outlook's Cockpit category). Only for the host to say, on a check's
   * line, that it was not filed by (issue 1197).
   */
  followed?: string;
  /**
   * The day the source gives this Item as due, a calendar day as `YYYY-MM-DD`
   * (an Outlook flag's date). Where the host would give the connection's days,
   * it gives this instead, and a later change is reported through
   * `ConnectorHost.reportDueDay`. Absent: the source names no day, and the
   * connection's days apply as they do for any Item.
   */
  dueDay?: string;
  /**
   * The addresses of the others on the one message this Item is made from, lower-case, never yours (issue 2169), for a source
   * whose Item follows no conversation. The host keeps those of an address's shape on the Item, at most
   * `ITEM_ADDRESSES_MOST`, and adds any it does not hold when the message is read again, unless the Item is dismissed by then. Absent: none known.
   */
  addresses?: readonly string[];
  /**
   * The conversation this Item follows at the source, and where it stands as
   * read, for a connector whose Items follow one (a Gmail thread under the
   * star). The host has the Item follow it, whether the Item was just made or
   * was already known, and then hands the connector its later messages to
   * report as turns (`followedConversations`, `reportTurn`). Absent: the Item
   * follows nothing.
   */
  conversation?: ConversationRead;
};

/**
 * One message of a conversation as the source holds it: who sent it - `you`
 * where the source says it was sent from the connected account, `them`
 * otherwise - when, and its first lines.
 */
export interface ConversationMessage {
  by: 'you' | 'them';
  /** Who sent it, as its source names them; null where it names nobody. */
  from: string | null;
  at: string;
  /** Its first lines, plain text; the host keeps the first 280 characters. */
  excerpt: string;
}

/** A conversation as a connector read it whole: where it is, and where it stands. */
export interface ConversationRead {
  /** The source's own id for the conversation, unique within the connected account. */
  id: string;
  /** Where the source shows it: its latest message, which a link to the conversation as a whole does not open where the source shows one message at a time. */
  link: string;
  latest: ConversationMessage;
  messageCount: number;
  /** When its first message was sent. */
  startedAt: string;
  /** Who it is with: the latest sender who is not the connected account, where there is one. */
  withWhom: string | null;
  /**
   * Whether anyone but you is on it: a sender or recipient who is not you
   * (issue 1760). `false` makes your latest message a note, which the host
   * leaves To do rather than waiting. Absent, from a source that does not say,
   * is yes.
   */
  othersOnIt?: boolean;
  /**
   * The addresses of everyone on it but you, as its messages' From, To and Cc
   * name them, lower-case and each once ("Inbox filing suggestions: a Gmail
   * email's addresses are dropped when it is brought in…", issue 2168). The host
   * keeps those of an address's shape on the Item, for its filing suggestion.
   * Absent, or empty, where the source says none: a LinkedIn conversation's
   * only address is LinkedIn's notification sender.
   */
  addresses?: readonly string[];
}

/**
 * A message added to a conversation an Item follows, reported by the connector
 * ("A Gmail starred conversation is one Item whose status follows who wrote
 * last", issue 1705). **The connector only says who wrote; the host decides
 * what that does to the Item**, the same rule for every source. `messageId` is
 * what makes reporting the same message twice change nothing.
 */
export interface ConversationTurn extends ConversationMessage {
  conversationId: string;
  messageId: string;
  /**
   * Where the source shows this message, which then opens the conversation in
   * place of the link it had. Absent: the conversation keeps its link, as one
   * whose messages have no address of their own does (a LinkedIn conversation).
   */
  link?: string;
  /** As `ConversationRead.othersOnIt`, as this message shows it. Absent is yes. */
  othersOnIt?: boolean;
  /** As `ConversationRead.addresses`, as this message names them: the Item gains any it does not hold yet. */
  addresses?: readonly string[];
  /**
   * The message's subject, cut as a title is, from what the connector already
   * read of it - never an extra request ("Email in a new child…", issue 1926).
   * The host titles a child made for a draft with it once your message is
   * read. Absent, or empty, where the source gives none: nothing is retitled.
   */
  subject?: string;
}

/**
 * What *Email…* asks a connector to make (issue 1708): a draft with this
 * subject and no recipient, or a reply in the conversation `replyIn` names.
 */
export interface DraftWanted {
  subject: string;
  /** The source's id of the conversation the Item follows, for a reply; null for a new conversation. */
  replyIn: string | null;
  /**
   * The text of the draft's body, written by the host and handed over as it is
   * (issue 1730). Absent: an empty body. A connector never writes it itself.
   */
  body?: string;
}

/**
 * One message of a conversation as a reply to it is written from
 * (`readConversationForReply`, issue 1730): who, when, and the text the message
 * itself adds, with the earlier emails it quotes taken out.
 */
export interface MessageForReply {
  by: 'you' | 'them';
  /** Who sent it, as its source names them; null where it names nobody. */
  from: string | null;
  /** When it was sent, an ISO instant. */
  at: string;
  /** Its own text without what it quotes, at most `ReplyReadLimits.characters` characters. */
  text: string;
}

/** How much of a conversation `readConversationForReply` may answer with. */
export interface ReplyReadLimits {
  /** The newest this many messages, oldest first. */
  messages: number;
  /** Each message's text is cut to this many characters. */
  characters: number;
}

/**
 * The one message a pasted link names, as a connector read it
 * (`readMessageAtLink`, "Read pasted Teams links", issue 1755): what an Item
 * the source's own save makes is made of.
 */
export interface MessageAtLink {
  /** The source's own id for the message, unique within the source. */
  sourceId: string;
  /** Who wrote it, as the source names them, cut to a title's length; null where it names nobody. */
  sender: string | null;
  /** When it was sent, an ISO instant; null where the source said nothing usable. */
  sentAt: string | null;
  /**
   * The captured message the Item holds from now on: the message as plain
   * text and, where a note was handed in, the note after it, written and cut
   * exactly as the source's own save writes a message with a note.
   */
  capturedMessage: string;
}

/** The draft a connector made, and where it lives. */
export interface DraftMade {
  /** The source's own id for the draft, which `draftsWaiting` hands back. */
  draftId: string;
  /** The conversation it is in: a new one's id, or `replyIn`. */
  conversationId: string;
  /** Where the source opens the draft, for the tab opened at the click. */
  draftLink: string;
  /** Where the source shows the conversation once the draft is sent. */
  conversationLink: string;
}

/**
 * What `findDraft` found of a draft `makeDraft` made ("Conversation follow-up:
 * Open, previews, drafts and Check now misbehave on real Gmail and Outlook
 * mailboxes", issue 1720): still there unsent, with where the source opens it;
 * or sent, its conversation holding a message of yours since the draft's
 * `after`, as the draft watch tells a draft sent from one deleted.
 *
 * `text`, only where the look asked for it (`DraftLook`), is the words the
 * draft itself holds, above any earlier email it quotes, as plain text ("Mail
 * follow-up: a Claude draft looks like any other and cannot be redone…", issue
 * 1732); null where the source cannot say what they are, as for a draft that
 * carries an attachment, which then counts as edited.
 */
export type DraftFound = { draftLink: string; text?: string | null } | { sent: true };

/** What a look for a draft also reads: its own words, for the host to tell an unchanged draft from one edited (issue 1732). */
export interface DraftLook {
  text: true;
}

/**
 * Claude's own unsent draft written again in place (`rewriteDraft`, issue 1732):
 * the words it holds now (`was`, as `findDraft` read them) replaced by `body`,
 * everything else it holds kept.
 */
export interface DraftRewrite {
  was: string;
  body: string;
}

/**
 * One email sent from the connection's mailbox, as *Follow a sent email…*
 * lists it ("Follow a sent email… in Capture", issue 1710): the conversation it
 * is in, what a person picks it by, and what an Item following that conversation
 * starts with. Newest first is the connector's to answer; the Worker sorts
 * again across mailboxes.
 */
export interface SentEmail {
  /** The source's id of the conversation the email is in, which an Item then follows. */
  conversationId: string;
  subject: string;
  /** Who it went to, as the source names them; null where it went to nobody it names. */
  to: string | null;
  /** When it was sent, an ISO instant. */
  sentAt: string;
  /** Where the source shows the conversation. */
  link: string;
  /** The email's first lines, on one line. */
  excerpt: string;
  /**
   * The addresses of everyone on this email but you, lower-case and each once: who wrote it and whom it went to ("Inbox
   * filing suggestions: an Outlook email, and one picked in Follow an email…, bring no addresses…", issue 2169). The host
   * keeps those of an address's shape, at most 50, and the pick puts them on the Item. Absent, or empty, where it names nobody else.
   */
  addresses?: readonly string[];
}

/**
 * One conversation of the mailbox as *Follow an email…* lists it (`listRecentEmails`, "Mail follow-up: an existing Item can't
 * follow an email", issue 2073): a `SentEmail` of its newest message, received or sent. `to` is then the other person:
 * whom you wrote to where `byYou`, whom it came from where not.
 */
export interface RecentEmail extends SentEmail {
  /** Whether you wrote the conversation's newest message (the source's Sent label), as opposed to someone else. */
  byYou: boolean;
}

/**
 * What a connector is asked when it looks for newsletters (`listNewsletterEmails`): the emails of one period, a page at a
 * time. `after` is on or after, `before` strictly earlier, both ISO instants. `page` is where the last answer said to
 * continue from, or null for the first.
 */
export interface NewsletterQuestion {
  after: string;
  before: string;
  page: string | null;
}

/**
 * One email that carries an unsubscribe header, as a look through the mail names it: its id at the source, who sent it
 * (`name` is empty where the sender gave none, `address` as the source wrote it), its subject, when it arrived (an ISO
 * instant) and where the source shows it. **Mail without the header never leaves the connector.**
 */
export interface NewsletterEmail {
  id: string;
  name: string;
  address: string;
  subject: string;
  at: string;
  link: string;
}

/**
 * One page of the answer to `listNewsletterEmails`: the emails of it that carry the header, how many emails the connector
 * looked at to find them (the host counts its step and its stop by this), and where the next page starts, or null at the end.
 */
export interface NewsletterPage {
  emails: NewsletterEmail[];
  looked: number;
  next: string | null;
}

/** What one email holds, as the source keeps it: HTML, text, both or neither. */
export interface NewsletterContent {
  html: string | null;
  text: string | null;
}

/**
 * What marking one email as read came to (`markNewslettersRead`): `done` where the source holds it as read now, or no longer holds
 * the email; `later` where it did not answer this time and asking again may work; `refused` where it refused in a way asking
 * again will not change.
 */
export type NewsletterMarked = 'done' | 'later' | 'refused';

/** A draft an open Item still waits on: its conversation, its id, and the time after which a message of yours means it was sent. */
export interface DraftWaiting {
  conversationId: string;
  draftId: string;
  /**
   * The conversation's latest message the Item knew of when the draft was
   * made; null for a conversation the draft started, where any message of
   * yours in it is the draft sent.
   */
  after: string | null;
}

/**
 * What the host offers a connector asked for something on demand, during a
 * person's request rather than on the cadence ("Email… makes a Gmail draft the
 * Item then follows", issue 1708): the connection's credential, opened once,
 * a rotated one handed back, and the connector's own saved state to read -
 * never to write, since a run may hold it meanwhile.
 */
export interface OnDemandHost {
  getCredentials(): Promise<Record<string, string>>;
  /** As `ConnectorHost.setCredentials`: saved only while the stored one is still the one opened. */
  setCredentials(credentials: Record<string, string>): Promise<void>;
  /** The connector's private state as the last run saved it, or null. */
  getState(): Promise<unknown>;
  /** Your Cockpit alias on the mailbox, as `ConnectorHost.ownAlias` has it (issue 2169): only ever left out of the others' addresses. Null or absent: none. */
  readonly ownAlias?: string | null;
  log(level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: unknown): void;
}

/**
 * An Item's names as the source holds them now, reported whenever the set
 * changes on an Item the connector already emitted (`ConnectorHost.reportNames`).
 * Whole, never a difference: the host works out what is new since the last
 * report, so reporting the same set twice changes nothing.
 */
export interface NamesReport {
  sourceId: string;
  names: readonly string[];
  /** As SourceItem.followed, for an Item already emitted. */
  followed?: string;
}

/**
 * The day a source now gives an Item as due, reported whenever it differs from
 * the last day the connector reported for an Item it already emitted
 * (`ConnectorHost.reportDueDay`). A calendar day as `YYYY-MM-DD`, never a time.
 */
export interface DueDayReport {
  sourceId: string;
  dueDay: string;
}

/**
 * Every source id one complete listing of the source saw, under the choice the
 * connection now follows. A connector reports it only when it read the source
 * to the end; one that could not list says nothing, since an empty listing
 * means the source holds nothing.
 */
export interface CompleteListing {
  choice: string;
  sourceIds: readonly string[];
  /**
   * How many marked things the source holds, for a listing whose `sourceIds`
   * name some twice over (an email's Item and its conversation's): what the
   * check's line says it listed. Absent: the number of distinct `sourceIds`.
   */
  count?: number;
}

/** What the host did with an emitted item: `filed` as a new Item, or `already-known` and left as it was. */
export type EmittedItem = 'filed' | 'already-known';

/**
 * A source-state change observed during sync (tombstones, completions).
 *
 * `resolved` is finished with at the source, which the host applies as done;
 * `reopened` is live at the source again, which the host applies as open and
 * undismissed. Either, on an Item already in that state, changes nothing.
 * Generic by the test above: Gmail's label coming off and going back on and
 * Notion's "done there counts as done" are the same need.
 */
export interface SourceStateChange {
  sourceId: string;
  change: 'resolved' | 'reopened' | 'removed';
  observedAt: string;
}

/**
 * An Item a person opened or closed in Cockpit, whose source should be opened
 * or closed to match - what the host hands a connector that mirrors open
 * state ("Take the Cockpit label off in Gmail when its task is done in
 * Cockpit", issue 728).
 *
 * **Wanted state, not an event**: the host keeps handing it over until the
 * connector confirms the source holds it, so a push that fails or stops is
 * made again, and doing it again must change nothing at the source. A change
 * still waiting here wins over a `SourceStateChange` that disagrees, since
 * the person's is the one the source has not heard yet.
 */
export interface OpenStateWanted {
  sourceId: string;
  open: boolean;
}

/**
 * What a connector answers when asked to mirror open state: the source ids
 * the source now holds as wanted (`confirmed`), and those it gave up on
 * because the source refuses the change for good (`gaveUp`). The host stops
 * handing either back, and logs a give-up as a refusal; a source id in
 * neither is handed over again next time. A bare list of source ids is
 * `confirmed` alone.
 */
export type MirroredOpenStates = string[] | { confirmed?: string[]; gaveUp?: string[] };

/**
 * What the host offers once it knows *whose* connection this is - the slice a
 * push gets, and the slice a sync gets on top of its own.
 *
 * Nothing here is reachable before that: a connection is what an account's
 * credential is sealed under, so handing any of it out unattributed would be
 * opening one account's secret on another account's say-so.
 */
export interface ConnectedAccountHost {
  /**
   * Decrypted credentials for this one connected account, opened on the first
   * call and never before ("Save a Teams message to Cockpit", issue 486).
   */
  getCredentials(): Promise<Record<string, string>>;

  /**
   * Normalized output lands here; the host owns persistence and dedup, and
   * files the Item under this connector's own id as its source. Says
   * whether the item was filed as a new Item or was already known, which a push
   * connector needs to tell whoever sent it what became of it.
   */
  emitItem(item: SourceItem): Promise<EmittedItem>;

  log(level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: unknown): void;
}

/**
 * Everything the host offers a connector pulling from a source. A connector may
 * use nothing else: no direct database access, no application imports, no
 * global fetch of host endpoints.
 */
export interface ConnectorHost extends ConnectedAccountHost {
  /**
   * The value of the connection's choice as stored when this run started, or
   * `null` for a connector that declares none (or a connection made before it
   * did). A connector learns the person changed it by comparing this with the
   * value it last ran under, which it keeps in its own state, and resets what
   * it listed; there is no event to miss.
   */
  readonly choice: string | null;

  /**
   * Your Cockpit alias on the mailbox as stored when this run started, for a
   * connector whose manifest declares `asksOwnAlias` (issue 1760): mail from it
   * is yours, and it counts as you on a conversation. Null or absent: none.
   */
  readonly ownAlias?: string | null;

  /** Opaque private state per connector+account: cursors, sync bookkeeping. */
  getState(): Promise<unknown>;
  setState(state: unknown): Promise<void>;

  /**
   * Hands back a credential the source rotated during this run, in the shape
   * `getCredentials` gave it, so the next run gets it. Saved only while the
   * stored one is still the one this run opened: a reconnect made meanwhile
   * wins.
   */
  setCredentials(credentials: Record<string, string>): Promise<void>;

  emitSourceStateChange(change: SourceStateChange): Promise<void>;

  /**
   * Reports a complete listing: the host closes, as a `resolved`
   * `SourceStateChange` would, every Item still open that this connection
   * brought in under `listing.choice` and the listing did not see - the
   * backstop for a source whose change history can lapse, and the
   * full-list-and-diff a source with no history needs. Items brought in under
   * another choice, or with none, and Items whose open state is still waiting
   * to reach the source (`OpenStateWanted`) are left as they are.
   */
  reportCompleteListing(listing: CompleteListing): Promise<void>;

  /**
   * Reports an Item's names after they changed at the source, for a connector
   * whose manifest declares `names`. A source id the host never filed is
   * ignored. The first report on an Item whose names were never recorded sets
   * them and files nothing.
   */
  reportNames(report: NamesReport): Promise<void>;

  /**
   * Which of these names, as the source spells them, name a Panel of this
   * connection's Workspace, by the one rule the host files by. A connector
   * asks each run, with every name its mailbox holds, and watches only
   * those (issue 2209). Answered in one call however many names, each as it
   * was given. A run that no longer holds its connection is refused, since an
   * empty answer would read as nothing being watched.
   */
  whichNamesNameAPanel(names: readonly string[]): Promise<string[]>;

  /**
   * Reports the day the source gives an Item as due, after it changed at the
   * source (or, for an Item filed before the connector reported days, the
   * first time). The host decides what it does: it moves the Item's date only
   * while that date is still one the connection gave, or the Item has none
   * and nobody set or cleared it. A source id the host never filed is
   * ignored, and the same day twice changes nothing.
   */
  reportDueDay(report: DueDayReport): Promise<void>;

  /**
   * The ids of the conversations this connection's open Items follow, as this
   * run starts: the ones whose later messages the connector reads and reports.
   * A finished or dismissed Item's conversation is not among them.
   */
  followedConversations(): Promise<string[]>;

  /**
   * Reports a message added to a conversation an open Item follows. The host
   * decides what it does to the Item, and changes nothing for a conversation
   * no open Item of this connection follows, or a message already reported.
   */
  reportTurn(turn: ConversationTurn): Promise<void>;

  /**
   * The drafts `makeDraft` made that open Items still wait on, as this is
   * asked: none sent yet as far as the host has heard (a turn of yours in the
   * conversation ends the wait). Asked once the conversations' turns of a run
   * are reported, so a draft sent and read this run is not among them.
   */
  draftsWaiting(): Promise<DraftWaiting[]>;

  /**
   * Reports a draft gone from the source with no message of yours sent in its
   * conversation since `after`: deleted unsent. The host puts the Item's
   * status back; a draft it no longer waits on changes nothing.
   */
  reportDraftGone(draft: Pick<DraftWaiting, 'conversationId' | 'draftId'>): Promise<void>;

  /** Rate-limit/backoff helper so connectors don't roll their own. */
  sleep(ms: number): Promise<void>;
}

/**
 * What the host offers a connector handling a push, *before* it knows whose
 * push it is ("Save a Teams message to Cockpit", issue 486).
 *
 * **One inbound address serves every connected account of a source**, and
 * nothing in the delivery is the host's to read: the connector is what proves
 * the call genuine and what says, in the source's own terms, which account it
 * names. So the step between the two halves is here rather than in any one
 * connector - a push-based connector after this one resolves its account the
 * same way rather than inventing the step again.
 *
 * Generic by the SDK's own test: a shared address that has to be attributed
 * before it can be acted on is a property of being pushed to, not of Teams.
 */
export interface PushHost {
  /**
   * The connection this account at the source belongs to, or `null` where no
   * Workspace has connected it.
   *
   * `externalAccountKey` is the same key the connection was stored under when
   * somebody connected the account, in the source's own terms - a plain
   * identifier, compared against plain identifiers. **Nothing account-scoped
   * exists until this has answered**, which is what keeps a push that matches
   * nothing from ever reaching a stored credential.
   */
  forAccount(externalAccountKey: string): Promise<ConnectedAccountHost | null>;

  log(level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: unknown): void;
}

/** What a run of `sync` may say about itself. */
export interface SyncAnswer {
  /** The run stopped before it had read all the source holds: check this connection again soon. */
  moreToDo?: boolean;
}

export interface Connector {
  manifest: ConnectorManifest;

  /**
   * Pull changes from the source. Sync strategy is the connector's private
   * business. It may answer `{ moreToDo: true }` where it stopped short of
   * what the source holds (at its own call budget, say), and the host then
   * checks the connection again soon rather than at its usual cadence;
   * answering nothing is the usual cadence. A run that fails answers nothing.
   */
  sync(host: ConnectorHost): Promise<void | SyncAnswer>;

  /**
   * The step turning a sign-in's reply into the account it connected, for a
   * connector whose manifest `auth` is `oauth2`. Pure: answers `null` where
   * the reply names nobody, which the host treats as a refused sign-in, and
   * `{ refused }` where it names somebody but the grant is not the one asked
   * for (a permission left unticked, no way to stay signed in). A connector
   * with `auth` of `none` is never signed in and is never asked.
   */
  accountFrom?(reply: SignInReply): ConnectedAccountIdentity | SignInRefused | null;

  /**
   * Ends the sign-in at the source, for a connector whose source keeps a grant
   * that should not outlive the connection. Called with the connection's
   * opened credential (as `getCredentials` gives it) once the connection is
   * already deleted, and only when no other Workspace holds the same account
   * at the source - revoking cuts those off too, so the host checks. **A
   * failure, thrown or rejected, never fails the disconnect**: it is logged and
   * not retried. Absent: nothing is revoked.
   */
  revoke?(credentials: Record<string, string>): Promise<void>;

  /**
   * Optional push ingress. The host routes POST /ingress/:connectorId/* here
   * verbatim; proving the call genuine is the connector's job, and so is the
   * Response, every source expecting its own acknowledgement.
   *
   * The host it is handed knows no account yet: `host.forAccount` is how the
   * connector turns the identity it read out of a verified call into the one
   * connection this push belongs to.
   */
  handleWebhook?(request: Request, host: PushHost): Promise<Response>;

  /**
   * Opens or closes these Items' sources to match, for a connector whose
   * manifest says it `mirrorsOpenState`; answers which the source now holds as
   * wanted and which it gave up on (`MirroredOpenStates`); whatever it leaves
   * out is handed over again next time.
   */
  mirrorOpenState?(host: ConnectorHost, wanted: OpenStateWanted[]): Promise<MirroredOpenStates>;

  /**
   * Makes a draft at the source, on demand while a person waits, for a
   * connector whose manifest `startsConversations` (issue 1708). Throws
   * `SourceError`, worded for the person, where the source would not; **a
   * draft made cannot be taken back**, so it is called once per click.
   */
  makeDraft?(host: OnDemandHost, draft: DraftWanted): Promise<DraftMade>;

  /**
   * Asks the source what became of a draft `makeDraft` made, on demand while a
   * person waits (issue 1720), told as `draftsWaiting` tells it: still there
   * unsent, and where it opens; sent, its conversation holding a message of
   * yours since `after`; or null where it is gone or in the bin, which counts
   * as deleted unsent. Throws `SourceError`, worded for the person, where the
   * source would not answer. Changes nothing at the source. Every connector
   * that makes drafts has it. Asked with `read`, a draft still there also says
   * its own words (`DraftFound.text`), read in the same calls.
   */
  findDraft?(host: OnDemandHost, draft: DraftWaiting, read?: DraftLook): Promise<DraftFound | null>;

  /**
   * Writes Claude's own unsent draft again in place, while a person waits
   * ("Mail follow-up: a Claude draft looks like any other and cannot be
   * redone…", issue 1732): the same draft, the same link, its words `was`
   * replaced by `body` and everything else it holds kept - never a delete and a
   * new draft. Answers `changed`, writing nothing, where what it reads to
   * rewrite the draft shows it is no longer only `was` in words (an attachment
   * added, or the words not found where they go), so it is the person's. That
   * the words still match the fingerprint is the host's to check, from the
   * look just before. Throws
   * `SourceError`, worded for the person, where the source would not, or the
   * draft is gone. For a connector that has `readConversationForReply`.
   */
  rewriteDraft?(host: OnDemandHost, draft: DraftWaiting, rewrite: DraftRewrite): Promise<'rewritten' | 'changed'>;

  /**
   * Lists the newest `limit` emails sent, one for each conversation (its newest), from the mailbox, newest first, on
   * demand while a person waits ("Follow a sent email… in Capture", issue
   * 1710), for a connector whose manifest `startsConversations`. Throws
   * `SourceError`, worded for the person, where the source would not answer.
   * Changes nothing at the source.
   */
  listRecentSent?(host: OnDemandHost, limit: number): Promise<SentEmail[]>;

  /**
   * Lists the newest `limit` conversations of the mailbox's inbox or sent mail, one each (its newest message), newest
   * first, saying for each whether you wrote that message, on demand while a person waits (*Follow an email…*, "Mail
   * follow-up: an existing Item can't follow an email", issue 2073). As `listRecentSent` otherwise. Absent: the
   * connector's sent mail (`listRecentSent`) is listed, each as yours.
   */
  listRecentEmails?(host: OnDemandHost, limit: number): Promise<RecentEmail[]>;

  /**
   * Reads the newest messages of a conversation for a reply to be written from,
   * on demand while a person waits (issue 1730), for a connector that can make a
   * draft with a body it is handed. Oldest first, drafts and messages in the
   * bin left out. Throws `SourceError`, worded for the person, where the source
   * would not answer. Changes nothing at the source.
   */
  readConversationForReply?(host: OnDemandHost, conversationId: string, limits: ReplyReadLimits): Promise<MessageForReply[]>;

  /**
   * Which of the codes its sign-in's tiers grant (`OAuthDescriptor.tiers`) a
   * connection needs to read the message at a link this connector declared in
   * `messageLinks` ("Read pasted Teams links", issue 1755), or null where no
   * grant reads it (a link to a source nothing can be asked of). Pure: the host
   * asks only connections holding the code, and none where it is null.
   */
  grantToRead?(link: string): string | null;

  /**
   * Reads the one message at a link this connector declared in `messageLinks`,
   * on demand from a background job ("Read pasted Teams links", issue 1755),
   * with `note` - what the person typed beside the link, the link taken out,
   * possibly empty - written after it as the source's own save writes a note.
   * Answers null where this connection cannot read it, for good: not there, not
   * allowed, the sign-in refused, or a link nothing can be asked of; the host
   * then asks the next connection, and **never marks the connection failing**,
   * since the paste is optional. Throws `SourceError` where the source did not
   * answer this time (busy, down, unreachable), which the host may try again.
   * Changes nothing at the source; a credential it renewed is handed back
   * through `host.setCredentials`.
   */
  readMessageAtLink?(host: OnDemandHost, link: string, note: string): Promise<MessageAtLink | null>;

  /**
   * Which emails of a period carry an unsubscribe header, newest first, a page of at most 200 emails looked at a time, on demand
   * from a background job and outside the regular check ("Reading digest: there is nowhere to say what to read…", issue 2445),
   * for a connector whose manifest `readsNewsletters`. Throws `SourceError`, worded for the person and holding no sender or
   * subject, where the source would not answer. Changes nothing at the source; a credential it renewed is handed back through
   * `host.setCredentials`.
   */
  listNewsletterEmails?(host: OnDemandHost, question: NewsletterQuestion): Promise<NewsletterPage>;

  /**
   * What one email holds, as HTML or text, or null where it is gone. For a connector whose manifest `readsNewsletters`;
   * throws `SourceError` as `listNewsletterEmails` does. Changes nothing at the source.
   */
  readNewsletterEmail?(host: OnDemandHost, id: string): Promise<NewsletterContent | null>;

  /**
   * Marks these emails as read at the source, each alone and never its conversation, at most four at once ('Reading digest:
   * nothing reads the newsletters you added…', issue 2446). For a connector whose manifest `readsNewsletters`. Says per id whether
   * that is done, to be tried later or refused (`NewsletterMarked`); throws `SourceError` only where nothing could be asked, as
   * a sign-in the source no longer accepts. It is a request of its own, apart from the marks a connection follows, so it never
   * finishes or reopens an Item.
   */
  markNewslettersRead?(host: OnDemandHost, ids: readonly string[]): Promise<Record<string, NewsletterMarked>>;
}
