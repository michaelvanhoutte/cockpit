import type { ConnectorHost, MirroredOpenStates, OpenStateWanted, SyncAnswer } from '@cockpit/connector-sdk';
import {
  ChangeRefused,
  NotAnswering,
  OutOfCalls,
  mailboxOf,
  type GmailConnectorConfig,
  type Mailbox,
} from './mailbox.js';
import { draftStillThere, latestSentSince } from './drafts.js';
import { LINKEDIN_PREFIX, NOTIFICATION_SEARCH, linkedInConversationOf, linkedInNotificationIn } from './linkedin.js';
import {
  STARRED,
  addedToFollowed,
  addedWhere,
  cockpitLabelIn,
  conversationFrom,
  conversationLink,
  conversationPage,
  conversationReadOf,
  emailHistoryPage,
  emailIdIn,
  emailIn,
  emailMarked,
  emailPage,
  emailSourceId,
  historyPage,
  labelChange,
  labelsChange,
  labelsPutOn,
  marksOn,
  namesOf,
  othersOn,
  sentFromIn,
  stillMarked,
  turnFrom,
  userLabelsIn,
  type EmailChanges,
} from './messages.js';

/**
 * A run of Gmail, in the order it must go (the quirks behind each step are in
 * the package README):
 *
 * 1. **Waiting open states are pushed first** (`mirrorOpenStates`), so what the
 *    history then reports of them agrees with the Items and changes nothing.
 * 2. **A complete listing where there is no position to read from** - first
 *    run, a position Gmail no longer keeps, or a changed choice - recorded
 *    position first, so whatever is marked while the listing runs is after it.
 * 3. **Then the history since the saved position**, a page at a time.
 *
 * A connection following the label brings in a conversation as an Item: one
 * that gains the `Cockpit` label, or a label that names a Panel of its
 * Workspace, from now on (issue 2209). Which labels name a Panel the host says,
 * from every label name the mailbox holds, at the start of a run and again where
 * the history names a label made since; the connector watches
 * those and `Cockpit` and nothing else, in the mailbox's whole history. A
 * Panel-named label already on a conversation when the connection is made, or
 * before the Panel was, brings nothing in. One following the star brings in the conversation of an email starred as one
 * Item that follows it (issue 1705): every message added to it later is
 * reported as a turn, starred or not, and the host decides the status. An Item
 * a release before made of one starred email is left as it was, closing when
 * that email's star comes off.
 *
 * A run that reaches its call budget saves where it was and answers that there
 * is more to do; the next run resumes inside the page it stopped in.
 */

/** How many labelled conversations Gmail is asked for at a time: about what one run can read. */
const PAGE_SIZE = 50;

/**
 * How many starred emails a listing asks for at a time. A listing by star
 * reads nothing but the ids, so a page costs one call whatever its size; 500 is
 * Gmail's ceiling.
 */
const STAR_PAGE_SIZE = 500;

/**
 * What the saved state's `history` means. Raised when it changes meaning - from
 * conversations of a page done to conversations grouping the emails of a page
 * done (2), then, by star, pages read without the star's filter so a reply is
 * seen (3), then, by label, pages read without the label's filter so several
 * labels are watched (4) - so a place saved under the old one is read again from the page's
 * start, or by star from the position, which is safe because everything
 * emitted is idempotent.
 */
const STATE_VERSION = 4;

/** How many history records Gmail is asked for at a time (its ceiling is 500). */
const HISTORY_PAGE_SIZE = 100;

/** What the connection says while its mailbox has no label called Cockpit. */
export const NO_LABEL =
  'there is no label called Cockpit in this account. Create it in Gmail, and label the conversations to bring in.';

/** The choice a connection that holds none follows. */
const DEFAULT_CHOICE = 'label';

/** How many conversations' taken-off labels the state keeps, to put back on a reopen: the latest. */
export const TOOK_KEPT = 500;

/**
 * Where bringing in one connection's conversations has got to: this connector's
 * private state, kept by the host as an opaque blob.
 *
 * `historyId` is the position history is read from, null while there is none;
 * `history` and `listing` each hold a place inside a page - the token that asks
 * for it and how many of its conversations are already done - so a run that
 * stops part-way never starts the page over, which a page larger than one
 * run's budget would otherwise never finish.
 */
export interface GmailState {
  /** What `done` counts (`STATE_VERSION`); a place saved under another is read again from its page's start. */
  readonly version: number;
  /** The choice this was kept under; a connection now following another starts over. */
  readonly choice: string;
  /** The mailbox's address, which is what a conversation's link names. */
  address: string | null;
  /**
   * The From addresses of messages this mailbox sent, a send-as alias among
   * them, as seen so far, the latest `SENDS_FROM_KEPT`: so a reply to an alias
   * does not count the alias as somebody else's (issue 2168). Absent until one is seen.
   */
  sendsFrom?: string[];
  /**
   * The labels *Done* took off each conversation, by its id, which a reopen
   * puts back (issue 2209): kept here and not on the link. Absent for a
   * conversation whose Item was closed by taking only `Cockpit` off.
   */
  took?: Record<string, string[]>;
  historyId: string | null;
  history: {
    pageToken: string | null;
    /** How many conversations of this page are done: a connection following the label's. */
    done: number;
    /** The messages of this page already reported as turns, by id: a connection following the star's. */
    turns: string[];
    /**
     * The conversations of this page already read, by id: a connection following
     * the star's. By id rather than a count, since which of a page's records
     * concern the star depends on the conversations followed, which a run that
     * resumes the page may find changed.
     */
    read: string[];
  };
  /** The complete listing under way, or null when none is. */
  listing: {
    /**
     * The labels a connection following the label lists, `Cockpit` first, and
     * which of them the listing is at: each is listed to the end in turn.
     * Absent in a listing saved before: `Cockpit` alone.
     */
    marks?: string[];
    at?: number;
    pageToken: string | null;
    done: number;
    /** Every source id the listing has seen so far: a conversation's by label, an email's and its conversation's by star. */
    seen: string[];
    /** Every page is read: the last of it is to be reported. */
    listed: boolean;
    /**
     * The front of each watched label's listing, read once more as the last of
     * it is reported, and which label that is at: kept so a run that stops
     * part-way, with many labels, does not start the front over.
     */
    front?: { at: number; ids: string[] };
  } | null;
}

function freshListing(): NonNullable<GmailState['listing']> {
  return { pageToken: null, done: 0, seen: [], listed: false };
}

function freshState(choice: string, address: string | null = null, sendsFrom: string[] = []): GmailState {
  return { version: STATE_VERSION, choice, address, ...(sendsFrom.length > 0 ? { sendsFrom } : {}), historyId: null, history: pageStart(), listing: null };
}

/** How many of the addresses this mailbox sends from the state keeps: the latest seen. */
export const SENDS_FROM_KEPT = 20;

/** The addresses this mailbox sends from, as a saved state holds them: strings with an `@`, each once, the latest `SENDS_FROM_KEPT`. */
export function sendsFromIn(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const kept = [...new Set(value.filter((one): one is string => typeof one === 'string' && one.includes('@')))];
  return kept.slice(-SENDS_FROM_KEPT);
}

/** The labels taken off, as a saved state holds them: ids by conversation, the latest `TOOK_KEPT` conversations; none where there are none. */
export function tookIn(value: unknown): Record<string, string[]> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const kept: Record<string, string[]> = {};
  for (const [threadId, ids] of Object.entries(value as Record<string, unknown>)) {
    const held = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
    if (held.length > 0) kept[threadId] = held;
  }
  const entries = Object.entries(kept);
  if (entries.length === 0) return null;
  return Object.fromEntries(entries.slice(-TOOK_KEPT));
}

/** A place at the start of a history page: its token, nothing of it done. */
function pageStart(pageToken: string | null = null): GmailState['history'] {
  return { pageToken, done: 0, turns: [], read: [] };
}

/**
 * The saved state, read - or a fresh one where there is none, it is unreadable,
 * or it was kept under another choice. One kept under an older `version` keeps
 * its position and the token of its page, but is read from that page's start;
 * a listing by star that was under way is listed again, its token having asked
 * Gmail for conversations and not emails.
 */
export function stateIn(saved: unknown, choice: string): GmailState {
  if (!saved || typeof saved !== 'object') return freshState(choice);
  const held = saved as Partial<GmailState>;
  const address = typeof held.address === 'string' && held.address ? held.address : null;
  const sendsFrom = sendsFromIn(held.sendsFrom);
  if (held.choice !== choice) return freshState(choice, address, sendsFrom);
  const took = tookIn(held.took);
  const current = held.version === STATE_VERSION;
  const history = held.history;
  const listing = held.listing;
  const count = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0);
  const token = (value: unknown) => (typeof value === 'string' && value ? value : null);
  const ids = (value: unknown) =>
    current && Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  return {
    version: STATE_VERSION,
    choice,
    address,
    ...(sendsFrom.length > 0 ? { sendsFrom } : {}),
    ...(took ? { took } : {}),
    historyId: typeof held.historyId === 'string' && held.historyId ? held.historyId : null,
    history: {
      // A page token saved before the history was read without the filter asked
      // for another query: that page is read again from the position, every
      // page of which is safe to read twice.
      pageToken: current ? token(history?.pageToken) : null,
      done: current ? count(history?.done) : 0,
      turns: ids(history?.turns),
      read: ids(history?.read),
    },
    listing:
      listing && typeof listing === 'object' && Array.isArray(listing.seen)
        ? !current && choice === 'star'
          ? freshListing()
          : {
              ...(Array.isArray(listing.marks) && listing.marks.every((id) => typeof id === 'string')
                ? { marks: [...listing.marks], at: count(listing.at) }
                : {}),
              pageToken: token(listing.pageToken),
              done: count(listing.done),
              seen: listing.seen.filter((id): id is string => typeof id === 'string'),
              listed: listing.listed === true,
              ...(listing.front && Array.isArray(listing.front.ids)
                ? { front: { at: count(listing.front.at), ids: listing.front.ids.filter((id): id is string => typeof id === 'string') } }
                : {}),
            }
        : null,
  };
}

export async function syncMailbox(host: ConnectorHost, config: GmailConnectorConfig): Promise<SyncAnswer | void> {
  const choice = host.choice ?? DEFAULT_CHOICE;
  const mailbox = await mailboxOf(host, config);
  const saved = await host.getState();
  const run = new Reading(host, mailbox, choice, stateIn(saved, choice), config.now ?? (() => new Date()));
  // A state read under an older meaning is handed back under the new one.
  if (saved && typeof saved === 'object' && (saved as Partial<GmailState>).version !== STATE_VERSION) run.mustKeep();
  try {
    await run.read();
  } catch (error) {
    // Where the run got to is kept for the next, whatever stopped it. A failed
    // save must not hide why the run stopped.
    await run.keep().catch(() => undefined);
    if (error instanceof OutOfCalls) return { moreToDo: true };
    // Gmail or Google not answering this time is a blip, as it was in the core:
    // logged and left for the next run, where a thrown error would put
    // "Failing" on the Connections window for five minutes. What is wrong for
    // good (a sign-in refused, no label) still throws.
    if (error instanceof NotAnswering) {
      host.log('warn', 'a Gmail connection could not be checked this time', { cause: error.message });
      return;
    }
    throw error;
  }
}

class Reading {
  /** Whether the state holds something the host has not been given. */
  #unsaved = false;
  /** Gmail's list of labels, once read this run: the connection following the label reads it to find the marks. */
  #labelList: unknown;
  /** The id of the label called Cockpit, where the mailbox has one. */
  #cockpit: string | null = null;
  #userLabels: Map<string, string> | undefined;
  /** What this run watches, as label ids (`#watch`). */
  #marks: readonly string[] = [];
  /** Labels the history names that Gmail's list does not hold, deleted since: not looked for again this run. */
  readonly #deletedLabels = new Set<string>();
  /** The conversations open Items follow, once asked this run: a connection following the star reads their turns. */
  #following: Set<string> | undefined;

  constructor(
    private readonly host: ConnectorHost,
    private readonly mailbox: Mailbox,
    private readonly choice: string,
    private readonly state: GmailState,
    private readonly now: () => Date,
  ) {}

  async read(): Promise<void> {
    this.#marks = await this.#watch();
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.state.historyId === null || this.state.listing) await this.#list(this.#marks);
      if ((await this.#readHistory()) === 'caught up') {
        if (this.choice === 'star') await this.#checkDrafts();
        // A send-as address a turn there taught is kept for the next run.
        await this.keep();
        return;
      }
      // The position lapsed: the complete listing, from a fresh position.
      this.state.historyId = null;
      this.state.history = pageStart();
      this.state.listing = null;
      this.#unsaved = true;
    }
  }

  /**
   * What this connection watches, as label ids: the star's, or `Cockpit` and
   * every label naming a Panel, from the list this run reads anyway.
   */
  async #watch(): Promise<readonly string[]> {
    if (this.choice === 'star') return [STARRED];
    const watching = await watchingLabels(this.host, this.mailbox);
    this.#labelList = watching.list;
    this.#userLabels = undefined;
    this.#cockpit = watching.cockpit;
    return watching.marks;
  }

  /**
   * Watches anew where a history page names a label made since this run read the
   * list of labels: left unknown, the position would move past the mail it was put
   * on, and no later run would read it.
   */
  async #watchLabelsMadeSince(answer: unknown): Promise<void> {
    const unknown = async () => {
      const held = await this.#labelNames();
      return [...labelsPutOn(answer)].filter((id) => id !== this.#cockpit && !held.has(id) && !this.#deletedLabels.has(id));
    };
    if ((await unknown()).length === 0) return;
    this.#marks = await this.#watch();
    for (const id of await unknown()) this.#deletedLabels.add(id);
  }

  /** The label whose id an Item's names leave out: the star's, or `Cockpit`. */
  #nameMark(): string | null {
    return this.choice === 'star' ? STARRED : this.#cockpit;
  }

  /**
   * The labels the person made, by id. Read at no cost where the connection
   * follows the label, whose run has the list already; a connection following
   * the star pays one call, the first time a run has names to report.
   */
  async #labelNames(): Promise<Map<string, string>> {
    if (!this.#userLabels) {
      this.#labelList ??= await this.mailbox.get('labels');
      this.#userLabels = userLabelsIn(this.#labelList);
    }
    return this.#userLabels;
  }

  /** Marks the state as holding something the host has not been given. */
  mustKeep(): void {
    this.#unsaved = true;
  }

  /** Hands the host the state, once, if it holds anything new. */
  async keep(): Promise<void> {
    if (!this.#unsaved) return;
    await this.host.setState(this.state);
    this.#unsaved = false;
  }

  async #list(markIds: readonly string[]): Promise<void> {
    const state = this.state;
    const marks = new Set(markIds);
    const markId = markIds[0]!;
    if (state.historyId === null) {
      const profile = (await this.mailbox.get('profile')) as { historyId?: unknown; emailAddress?: unknown } | null;
      const historyId = profile?.historyId;
      if (typeof historyId !== 'string' && typeof historyId !== 'number') {
        throw new NotAnswering('Gmail gave no history position');
      }
      if (typeof profile?.emailAddress === 'string' && profile.emailAddress) state.address = profile.emailAddress;
      state.historyId = String(historyId);
      state.history = pageStart();
      state.listing = freshListing();
      // The position first, so whatever is marked while the listing runs is
      // after it, and the history reads it.
      this.#unsaved = true;
      await this.keep();
    }
    const listing = state.listing!;
    const byStar = this.choice === 'star';
    // By label, each watched label is listed to the end in turn; only a conversation
    // labelled Cockpit is brought in, the rest being seen so that listing closes none
    // of them. A Panel-named label on a conversation before it counted brings nothing in.
    if (!byStar) {
      listing.marks ??= [...markIds];
      listing.at ??= 0;
    }

    while (!listing.listed) {
      if (byStar) {
        // By star, a listing only closes: Gmail says an email is starred and
        // never when, so nothing starred before the position is brought in.
        // It names each email's Item and its conversation's, so both kinds of
        // Item close correctly.
        const page = emailPage(await this.mailbox.get(this.#listQuery(markId, listing.pageToken)));
        listing.seen.push(...starredSourceIds(page.emails));
        listing.pageToken = page.nextPageToken;
        listing.listed = page.nextPageToken === null;
      } else {
        const label = listing.marks![listing.at!];
        if (label === undefined) {
          listing.listed = true;
          continue;
        }
        if (!marks.has(label)) {
          // No longer watched (deleted, or no longer naming a Panel) since the listing began: skipped.
          listing.at = listing.at! + 1;
          listing.pageToken = null;
          listing.done = 0;
          listing.listed = listing.at >= listing.marks!.length;
          this.#unsaved = true;
          continue;
        }
        const page = conversationPage(await this.mailbox.get(this.#listQuery(label, listing.pageToken)));
        for (let index = listing.done; index < page.threadIds.length; index++) {
          if (label === this.#cockpit) await this.#follow(page.threadIds[index]!, marks, true);
          listing.seen.push(page.threadIds[index]!);
          listing.done = index + 1;
          this.#unsaved = true;
        }
        listing.pageToken = page.nextPageToken;
        if (page.nextPageToken === null) {
          listing.at = listing.at! + 1;
          listing.listed = listing.at >= listing.marks!.length;
        }
      }
      listing.done = 0;
      this.#unsaved = true;
      await this.keep();
    }

    // A reply moves a conversation to the front of the listing, past a reader
    // part-way down it: the front is read once more so none is missed for it.
    const frontIds: string[] = [];
    if (byStar) {
      frontIds.push(...starredSourceIds(emailPage(await this.mailbox.get(this.#listQuery(markId, null))).emails));
    } else {
      const front = (listing.front ??= { at: 0, ids: [] });
      while (front.at < listing.marks!.length) {
        const label = listing.marks![front.at]!;
        if (marks.has(label)) front.ids.push(...conversationPage(await this.mailbox.get(this.#listQuery(label, null))).threadIds);
        front.at++;
        this.#unsaved = true;
      }
      frontIds.push(...front.ids);
    }
    const sourceIds = [...new Set([...listing.seen, ...frontIds])];
    // Without the label called Cockpit nothing it brought in is listed, so
    // a listing would close every such Item: it closes none.
    if (byStar || this.#cockpit !== null) await this.host.reportCompleteListing({
      choice: this.choice,
      sourceIds,
      // By star the ids name each email's Item and its conversation's: what is
      // starred is the emails.
      ...(byStar ? { count: sourceIds.filter((id) => emailIdIn(id) !== null).length } : {}),
    });
    state.listing = null;
    this.#unsaved = true;
    await this.keep();
  }

  /** The mailbox's address, asked for only if the state somehow holds none. */
  async #address(): Promise<string> {
    if (this.state.address === null) {
      const profile = (await this.mailbox.get('profile')) as { emailAddress?: unknown } | null;
      this.state.address = typeof profile?.emailAddress === 'string' ? profile.emailAddress : '';
      this.#unsaved = true;
    }
    return this.state.address;
  }

  /**
   * The addresses this mailbox sends from, after learning those of the messages
   * read now that it sent (`sentFromIn`), the latest kept in the state.
   */
  #sendsFrom(read: readonly unknown[]): string[] {
    const held = this.state.sendsFrom ?? [];
    const seen = sentFromIn(read);
    // Each seen now moves to the end, so the latest seen are the ones kept.
    const now = [...held.filter((address) => !seen.includes(address)), ...seen].slice(-SENDS_FROM_KEPT);
    if (now.length !== held.length || now.some((address, at) => address !== held[at])) {
      this.state.sendsFrom = now;
      this.#unsaved = true;
    }
    return this.state.sendsFrom ?? [];
  }

  #listQuery(markId: string, pageToken: string | null): string {
    const query = new URLSearchParams({
      labelIds: markId,
      maxResults: String(this.choice === 'star' ? STAR_PAGE_SIZE : PAGE_SIZE),
    });
    if (pageToken) query.set('pageToken', pageToken);
    // By star it lists emails, since a star belongs to one; by label, conversations.
    return `${this.choice === 'star' ? 'messages' : 'threads'}?${query}`;
  }

  /**
   * Reads Gmail's history from the saved position a page at a time. The
   * position moves only once the last page's conversations are done, so a run
   * that stops reads that page again from where it stopped, and anything read
   * twice is already known to the host. Gmail answers 404 for a position it no
   * longer keeps, after about a week: that is `lapsed`.
   */
  async #readHistory(): Promise<'caught up' | 'lapsed'> {
    const state = this.state;
    const byStar = this.choice === 'star';
    for (;;) {
      const query = new URLSearchParams({ startHistoryId: state.historyId!, maxResults: String(HISTORY_PAGE_SIZE) });
      // Every message added is read, since Gmail filters by one label only
      // and a connection following the label may watch several; what does not
      // concern the marks is left out as the page is read (`historyPage`).
      for (const type of ['messageAdded', 'messageDeleted', 'labelAdded', 'labelRemoved']) {
        query.append('historyTypes', type);
      }
      if (state.history.pageToken) query.set('pageToken', state.history.pageToken);
      const answer = await this.mailbox.get(`history?${query}`);
      if (answer === null) return 'lapsed';
      if (!byStar) await this.#watchLabelsMadeSince(answer);
      const watched = new Set(this.#marks);

      const page = byStar ? await this.#followEmails(answer, watched) : await this.#followConversations(answer, watched);

      if (page.nextPageToken) {
        state.history = pageStart(page.nextPageToken);
        this.#unsaved = true;
      } else {
        if (page.historyId === null) throw new NotAnswering('Gmail gave no history position');
        if (
          page.historyId !== state.historyId ||
          state.history.pageToken !== null ||
          state.history.done > 0 ||
          state.history.turns.length > 0 ||
          state.history.read.length > 0
        ) {
          this.#unsaved = true;
        }
        state.historyId = page.historyId;
        state.history = pageStart();
      }
      await this.keep();
      if (!page.nextPageToken) return 'caught up';
    }
  }

  /** One history page of a connection following the label: each conversation it names, read once. */
  async #followConversations(answer: unknown, marks: ReadonlySet<string>): Promise<{ nextPageToken: string | null; historyId: string | null }> {
    const state = this.state;
    const page = historyPage(answer, marks);
    const gained = new Set(page.gained);
    const changed = new Set(page.changed);
    const affected = [...new Set([...page.changed, ...page.gained, ...page.relabelled])];
    for (let index = state.history.done; index < affected.length; index++) {
      const threadId = affected[index]!;
      // A conversation only relabelled has its names read again and nothing
      // else: it neither closes nor reopens.
      if (!gained.has(threadId) && !changed.has(threadId)) await this.#reportNames(threadId, marks);
      else await this.#follow(threadId, marks, gained.has(threadId));
      state.history.done = index + 1;
      this.#unsaved = true;
    }
    return page;
  }

  /**
   * One history page of a connection following the star, read without the
   * star's filter: first each message added to a conversation an open Item
   * follows, reported as a turn, each once; then each conversation the star's
   * own changes name, read once, whatever number of its emails changed.
   * Turns first, so a reply that arrives starred moves the status before the
   * star's read of the conversation records it as where things stand.
   */
  async #followEmails(answer: unknown, markId: ReadonlySet<string>): Promise<{ nextPageToken: string | null; historyId: string | null }> {
    const state = this.state;
    const followed = await this.#followed();
    for (const added of addedToFollowed(answer, followed)) {
      if (state.history.turns.includes(added.id)) continue;
      await this.#reportTurn(added.id, added.threadId);
      state.history.turns.push(added.id);
      this.#unsaved = true;
    }
    await this.#reportLinkedInTurns(answer, followed);
    const page = emailHistoryPage(answer, markId, followed);
    for (const changes of page.conversations) {
      if (state.history.read.includes(changes.threadId)) continue;
      await this.#followEmailsOf(changes, markId, followed);
      state.history.read.push(changes.threadId);
      this.#unsaved = true;
    }
    return page;
  }

  /**
   * The conversations this connection's open Items follow, asked of the host
   * once a run, and joined by each this run brings in or reopens.
   */
  async #followed(): Promise<ReadonlySet<string>> {
    this.#following ??= new Set(await this.host.followedConversations());
    return this.#following;
  }

  /**
   * Reads one message added to a followed conversation and reports it as a
   * turn - unless it is gone by now, a draft, or in the bin or spam.
   */
  async #reportTurn(messageId: string, conversationId: string): Promise<void> {
    const message = await this.mailbox.get(`messages/${encodeURIComponent(messageId)}?format=full`);
    const turn = turnFrom(message);
    if (!turn) return;
    const address = await this.#address();
    await this.host.reportTurn({
      conversationId,
      messageId,
      ...turn,
      // The conversation's link moves to the newest message, which Open then shows (issue 1720).
      link: conversationLink(messageId, address),
      // Whoever this message adds to the conversation, which the Item gains (issue 2168).
      addresses: othersOn([message], address, this.#sendsFrom([message])),
    });
  }

  /**
   * The LinkedIn message notifications added on this page, reported as turns of
   * the LinkedIn conversations open Items follow ("Follow the LinkedIn
   * conversation instead of the notification", issue 1711). A notification
   * arrives in a Gmail thread of its own, starred or not, so which conversation
   * it is about is known only from its body.
   *
   * **Mail is read in full only if it is from LinkedIn's notification sender**,
   * and only while an Item follows a LinkedIn conversation: Gmail's history
   * names no sender, so one search for that sender's mail stands between a page
   * of added messages and the few worth reading.
   */
  async #reportLinkedInTurns(answer: unknown, followed: ReadonlySet<string>): Promise<void> {
    if (![...followed].some((id) => id.startsWith(LINKEDIN_PREFIX))) return;
    const state = this.state;
    const added = addedWhere(answer, () => true).filter((one) => !state.history.turns.includes(one.id));
    if (added.length === 0) return;
    const query = new URLSearchParams({ q: NOTIFICATION_SEARCH, maxResults: String(HISTORY_PAGE_SIZE) });
    const notifications = new Set(emailPage(await this.mailbox.get(`messages?${query}`)).emails.map((email) => email.id));
    for (const one of added) {
      if (!notifications.has(one.id)) continue;
      const notification = linkedInNotificationIn(
        await this.mailbox.get(`messages/${encodeURIComponent(one.id)}?format=full`),
      );
      if (notification && followed.has(notification.conversationId)) {
        await this.host.reportTurn({
          conversationId: notification.conversationId,
          messageId: one.id,
          ...notification.turn,
        });
      }
      state.history.turns.push(one.id);
      this.#unsaved = true;
    }
  }

  /**
   * Reads one conversation the star's changes name and says what became of it
   * (issue 1705):
   *
   * - **An email that gained the star** brings the conversation in as one
   *   Item, which follows it - or, where the host already knew it, reopens it
   *   and follows it again. A second email starred in it adds nothing new.
   * - **No email left starred** (unstarred, in the bin or gone) closes it.
   * - **A starred email taken back out of the bin or spam** brings it back as
   *   gaining the star does, where no open Item follows it.
   * - **A label changed** on one of its emails reports its names again.
   *
   * An Item from before, made of one email (`message:`), is left as it was: it
   * only closes when that email's star comes off, and never follows.
   */
  async #followEmailsOf(changes: EmailChanges, markId: ReadonlySet<string>, followed: ReadonlySet<string>): Promise<void> {
    const { threadId } = changes;
    const gained = changes.gained.length > 0;
    const thread = await this.mailbox.get(`threads/${encodeURIComponent(threadId)}?format=${gained ? 'full' : 'minimal'}`);
    const observedAt = this.now().toISOString();
    for (const emailId of new Set(changes.changed)) {
      // Only a read of the email says which way a change went.
      if (!emailMarked(thread === null ? null : emailIn(thread, emailId), markId)) {
        await this.host.emitSourceStateChange({ sourceId: emailSourceId(emailId), change: 'resolved', observedAt });
      }
    }
    if (thread === null || !stillMarked(thread, markId)) {
      await this.host.emitSourceStateChange({ sourceId: threadId, change: 'resolved', observedAt });
      return;
    }
    // An email whose change leaves it starred - taken back out of the bin or
    // spam - brings the conversation back as starring it would, read again for
    // where it stands, unless an open Item follows it already.
    const restored =
      !gained && !followed.has(threadId) && changes.changed.some((emailId) => emailMarked(emailIn(thread, emailId), markId));
    if (!gained && !restored) {
      if (changes.relabelled.length > 0) await this.#say(threadId, thread);
      return;
    }
    const full = gained ? thread : await this.mailbox.get(`threads/${encodeURIComponent(threadId)}?format=full`);
    if (full === null) return;
    const address = await this.#address();
    const conversation = conversationFrom(full, markId, address);
    if (!conversation) return;
    // Where things stand, from the read already made: the host takes it only
    // where it is new to the Item - messages a followed Item heard of as turns
    // change nothing, and ones it missed (while it was done) are caught up.
    // A thread of LinkedIn message notifications is the LinkedIn conversation
    // they are about (issue 1711); already followed by an open Item, a star on
    // another notification of it adds to that Item rather than making another.
    const linkedIn = linkedInConversationOf(full);
    if (linkedIn && followed.has(linkedIn.id)) return;
    const messages = (full as { messages?: unknown }).messages;
    const read = linkedIn ?? conversationReadOf(full, address, this.#sendsFrom(Array.isArray(messages) ? messages : []));
    const filing = await this.host.emitItem({
      sourceId: threadId,
      sourceLink: conversation.link,
      sender: conversation.sender,
      sourceTimestamp: conversation.sentAt,
      capturedMessage: conversation.text,
      title: conversation.title,
      ...(conversation.titleIsAll ? { titleIsAll: true as const } : {}),
      choice: this.choice,
      names: namesOf(full, await this.#labelNames(), this.#nameMark()),
      ...(read ? { conversation: read } : {}),
    });
    if (filing === 'already-known') {
      await this.host.emitSourceStateChange({ sourceId: threadId, change: 'reopened', observedAt });
    }
    // Followed from here on where it now is, so a message added to it on a
    // later page of this run is read as a turn too.
    if (read) this.#following?.add(read.id);
  }

  /**
   * The drafts *Email…* made that open Items still wait on ("Email… makes a
   * Gmail draft the Item then follows", issue 1708), asked once the history is
   * read to the end, so a draft sent and read as a turn this run is no longer
   * among them. One still in Gmail changes nothing. One gone is reported gone
   * - deleted unsent - unless its conversation holds a message sent from this
   * mailbox since: the draft sent, whose turn is reported here, since the
   * history may never report it (sent while the Item was done, or while the
   * position lapsed). A turn reported twice is applied once.
   */
  async #checkDrafts(): Promise<void> {
    for (const draft of await this.host.draftsWaiting()) {
      // A draft in the bin is deleted unsent, though Gmail keeps it until the bin is emptied (issue 1720).
      if (draftStillThere(await this.mailbox.get(`drafts/${encodeURIComponent(draft.draftId)}?format=minimal`)) !== null) continue;
      const thread = await this.mailbox.get(`threads/${encodeURIComponent(draft.conversationId)}?format=minimal`);
      const sent = thread === null ? null : latestSentSince(thread, draft.after);
      if (sent !== null) await this.#reportTurn(sent, draft.conversationId);
      else await this.host.reportDraftGone({ conversationId: draft.conversationId, draftId: draft.draftId });
    }
  }

  /** Reports the names of a conversation read, whole; the host works out what is new. */
  async #say(threadId: string, thread: unknown): Promise<void> {
    await this.host.reportNames({ sourceId: threadId, names: namesOf(thread, await this.#labelNames(), this.#nameMark()) });
  }

  /** Reads a conversation whose labels changed, and reports its names if it is still marked. */
  async #reportNames(threadId: string, marks: ReadonlySet<string>): Promise<void> {
    const thread = await this.mailbox.get(`threads/${encodeURIComponent(threadId)}?format=minimal`);
    if (thread !== null && stillMarked(thread, marks)) await this.#say(threadId, thread);
  }

  /**
   * Reads one conversation and says what became of it: gone, in the bin or no
   * longer marked is `resolved`; marked is brought in as a titled Task where
   * `bringIn` says it should be, and `reopened` where the host already knew it
   * (which changes nothing for an Item that is open, and not at all while a
   * change of Cockpit's is waiting for Gmail).
   */
  async #follow(threadId: string, marks: ReadonlySet<string>, bringIn: boolean): Promise<void> {
    const thread = await this.mailbox.get(`threads/${encodeURIComponent(threadId)}?format=${bringIn ? 'full' : 'minimal'}`);
    const observedAt = this.now().toISOString();
    if (thread === null || !stillMarked(thread, marks)) {
      await this.host.emitSourceStateChange({ sourceId: threadId, change: 'resolved', observedAt });
      return;
    }
    // Marked again, so what *Done* took off it is on it: nothing left to put back.
    if (this.state.took?.[threadId]) {
      delete this.state.took[threadId];
      if (Object.keys(this.state.took).length === 0) delete this.state.took;
      this.#unsaved = true;
    }
    if (!bringIn) {
      await this.#say(threadId, thread);
      await this.host.emitSourceStateChange({ sourceId: threadId, change: 'reopened', observedAt });
      return;
    }
    const conversation = conversationFrom(thread, marks, await this.#address());
    if (!conversation) return;
    const filing = await this.host.emitItem({
      sourceId: conversation.threadId,
      sourceLink: conversation.link,
      sender: conversation.sender,
      sourceTimestamp: conversation.sentAt,
      capturedMessage: conversation.text,
      title: conversation.title,
      ...(conversation.titleIsAll ? { titleIsAll: true as const } : {}),
      choice: this.choice,
      names: namesOf(thread, await this.#labelNames(), this.#nameMark()),
    });
    if (filing === 'already-known') {
      await this.host.emitSourceStateChange({ sourceId: threadId, change: 'reopened', observedAt });
    }
  }
}

/**
 * What a page of starred emails says is still open: each email's Item, and its
 * conversation's - the Item an earlier release made of it, which stays open
 * while any email in the conversation is starred.
 */
function starredSourceIds(emails: readonly { id: string; threadId: string }[]): string[] {
  return [...new Set(emails.flatMap((email) => [emailSourceId(email.id), email.threadId]))];
}

/**
 * What a connection following the label watches: the label called Cockpit,
 * where the mailbox has one, and every label whose name names a Panel of the
 * connection's Workspace (issue 2209) - which labels do, the host says in one
 * call, from every label name the list holds. `Cockpit` first, the rest in the
 * order Gmail lists them. A mailbox with neither cannot be read, and says so.
 */
async function watchingLabels(
  host: ConnectorHost,
  mailbox: Mailbox,
): Promise<{ marks: string[]; cockpit: string | null; list: unknown }> {
  const list = await mailbox.get('labels');
  const cockpit = cockpitLabelIn(list);
  const labels = [...userLabelsIn(list)].filter(([id]) => id !== cockpit);
  const names = [...new Set(labels.map(([, name]) => name))];
  const naming = new Set(names.length === 0 ? [] : await host.whichNamesNameAPanel(names));
  const marks = [...(cockpit ? [cockpit] : []), ...labels.filter(([, name]) => naming.has(name)).map(([id]) => id)];
  if (marks.length === 0) throw new Error(NO_LABEL);
  return { marks, cockpit, list };
}

/**
 * Puts the mark on, or takes it off, each conversation whose Item a person
 * opened or closed in Cockpit - the mark followed alone, on the whole
 * conversation, and nothing else of the mailbox. **By star, Done takes the star
 * off every email of the conversation**, so a later message in it reopens
 * nothing; reopening such an Item in Cockpit while no email of it is starred is
 * given up on, since starring the whole conversation would star emails nobody
 * chose, and the host then has the Item stop following it. An Item a release
 * before made of one email has the star put on or taken off that email alone.
 *
 * **By label, Done takes off the labels that brought the conversation in** -
 * `Cockpit` and any label naming a Panel it carries - and the state keeps which,
 * so a reopen puts those back and no others (issue 2209). Where `Cockpit` is
 * all that is watched, it is the one label and nothing is read first; a reopen
 * with nothing kept puts `Cockpit` back, as every Item before did.
 *
 * **Confirmed only once Gmail has answered**, so a run that stops between the
 * call and the host's record pushes it again, which changes nothing at Gmail. A
 * conversation that is gone has nothing left to mark, and counts as confirmed.
 * Gmail not answering, or holding the mailbox back with a rate limit, leaves
 * the rest waiting for the next run. **One Gmail will never take is given up
 * on**, rather than asked again first on every run, where it would hold up
 * everything else.
 */
export async function mirrorOpenStates(
  host: ConnectorHost,
  config: GmailConnectorConfig,
  wanted: OpenStateWanted[],
): Promise<MirroredOpenStates> {
  const mailbox = await mailboxOf(host, config);
  const choice = host.choice ?? DEFAULT_CHOICE;
  const confirmed: string[] = [];
  const gaveUp: string[] = [];
  /** The labels taken off and not yet put back, as the state holds them, once this run changes them. */
  let took: Record<string, string[]> | null = null;
  const takenOff = async () => (took ??= { ...(tookIn(((await host.getState()) as Partial<GmailState> | null)?.took) ?? {}) });
  /** Whether what is kept differs from what the state held, so nothing is written for a read alone. */
  let tookChanged = false;
  try {
    if (choice === 'star') {
      const markId = STARRED;
      for (const one of wanted) {
        const emailId = emailIdIn(one.sourceId);
        if (emailId === null && one.open) {
          // Still starred, there is nothing to put back. Otherwise it is given up
          // on, and the host has the Item stop following the conversation.
          const thread = await mailbox.get(`threads/${encodeURIComponent(one.sourceId)}?format=minimal`);
          if (thread !== null && stillMarked(thread, markId)) {
            confirmed.push(one.sourceId);
          } else {
            host.log('info', 'a starred conversation reopened in Cockpit is not starred again in Gmail', {});
            gaveUp.push(one.sourceId);
          }
          continue;
        }
        try {
          const path =
            emailId === null
              ? `threads/${encodeURIComponent(one.sourceId)}/modify`
              : `messages/${encodeURIComponent(emailId)}/modify`;
          await mailbox.post(path, labelChange(markId, one.open));
          confirmed.push(one.sourceId);
        } catch (error) {
          if (!(error instanceof ChangeRefused)) throw error;
          host.log('warn', 'Gmail refused a label change, which is no longer asked of it', { status: error.status });
          gaveUp.push(one.sourceId);
        }
      }
    } else {
      const { marks, cockpit, list } = await watchingLabels(host, mailbox);
      const existing = userLabelsIn(list);
      const alone = cockpit !== null && marks.length === 1;
      for (const one of wanted) {
        const path = `threads/${encodeURIComponent(one.sourceId)}/modify`;
        try {
          if (one.open) {
            // A label deleted since *Done* is not asked for back: Gmail would refuse the whole change.
            const kept = ((await takenOff())[one.sourceId] ?? []).filter((id) => existing.has(id));
            const back = kept.length > 0 ? kept : cockpit ? [cockpit] : [];
            if (back.length === 0) {
              host.log('info', 'a conversation reopened in Cockpit has no label to put back', {});
              gaveUp.push(one.sourceId);
              continue;
            }
            await mailbox.post(path, labelsChange(back, true));
            if ((await takenOff())[one.sourceId]) {
              delete (await takenOff())[one.sourceId];
              tookChanged = true;
            }
          } else if (alone) {
            await mailbox.post(path, labelChange(cockpit, false));
          } else {
            const thread = await mailbox.get(`threads/${encodeURIComponent(one.sourceId)}?format=minimal`);
            const off = thread === null ? [] : marksOn(thread, new Set(marks));
            if (off.length > 0) {
              await mailbox.post(path, labelsChange(off, false));
              const held = await takenOff();
              held[one.sourceId] = [...new Set([...(held[one.sourceId] ?? []), ...off])];
              tookChanged = true;
            }
          }
          confirmed.push(one.sourceId);
        } catch (error) {
          if (!(error instanceof ChangeRefused)) throw error;
          host.log('warn', 'Gmail refused a label change, which is no longer asked of it', { status: error.status });
          gaveUp.push(one.sourceId);
        }
      }
    }
  } catch (error) {
    // Out of calls, or Gmail not answering this time: what was done stands,
    // and the rest is handed back next run.
    if (!(error instanceof OutOfCalls) && !(error instanceof NotAnswering)) throw error;
  } finally {
    if (took && tookChanged) {
      // A failure here must not hide what stopped the run.
      try {
        const saved = (await host.getState()) as Record<string, unknown> | null;
        if (saved && typeof saved === 'object') {
          const { took: _before, ...rest } = saved;
          const kept = tookIn(took);
          await host.setState(kept ? { ...rest, took: kept } : rest);
        }
      } catch {
        host.log('warn', 'the labels Done took off could not be kept', {});
      }
    }
  }
  return { confirmed, gaveUp };
}
