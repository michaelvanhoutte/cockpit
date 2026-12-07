import type { ConnectorHost, SyncAnswer } from '@cockpit/connector-sdk';
import { NotAnswering, OutOfCalls, mailboxOf, type Mailbox, type OutlookConnectorConfig } from './graph.js';
import { checkDrafts } from './drafts.js';
import { OVERLAP_MS, conversationMessages, foldersOf, reportTurnsSince, standingOf, type Folders } from './conversations.js';
import {
  COCKPIT_CATEGORY,
  COCKPIT_ONLY,
  LIST_FIELDS,
  READ_FIELDS,
  categoryFilter,
  conversationKey,
  deletedItemsIn,
  markFilter,
  markOf,
  messageFrom,
  messagePage,
  nameKey,
  namesOf,
  sendFromAddresses,
  watchedAmong,
  type Mark,
} from './messages.js';
import { tookIn, watchedNames, watchingOf, type TookOff, type Watching } from './watching.js';

/**
 * A run of Outlook, in the order it must go (the quirks behind each step are in
 * the package README). Before it, the host has had the waiting open states
 * pushed (`mirrorOpenStates`), so the listing agrees with what was pushed.
 *
 * 1. **List the immutable ids of every message carrying the mark**, mailbox-wide
 *    and leaving out Deleted Items, a page at a time. A listing that stops
 *    between pages reports nothing, so nothing is closed for it.
 * 2. **Read in full, and emit, only the ids the previous listing did not see.**
 *    The host answers `already-known` for one it has filed before, which is
 *    reported reopened: that is a message marked again after its Item closed.
 * 3. **Report the listing complete under the choice**, so the host closes the
 *    Items of messages that lost the mark or left for Deleted Items.
 * 4. **Keep the listing** as the next run's previous one - only now, after the
 *    emits succeeded, so a run that stops earlier reads the same ids again and
 *    finds them known.
 *
 * A run that reaches its call budget keeps what it emitted and answers that
 * there is more to do.
 *
 * **Marks count from connecting** (issue 2208). A connection with no saved
 * listing under its mark (new, or switched) has no baseline: its first complete
 * listing is recorded as already seen and brings nothing in (`recordBaseline`).
 * A listing cut short saves nothing, so the next run starts the baseline again;
 * Outlook's last-modified time is not the signal, since reading a message bumps it.
 *
 * **Following the flag brings in a conversation, not a message** ("Outlook
 * follows the flagged conversation as Gmail does", issue 1707): a flagged
 * message the run has not read, in a conversation no open Item follows, is
 * read in full and its conversation read whole, and is emitted under
 * `conversation:` and the conversation's id, following it. Between the listing
 * and that, one read of the mail received since the last run (every folder,
 * `conversations.ts`) reports each message in a followed conversation as a
 * turn, and each draft *Email…* made that is still waited on is read once
 * (`drafts.ts`, issue 1709). An Item made of one message before stays as it was
 * (`seen`), and never follows.
 *
 * **Following the category works by conversation too** ("Connecting mail: an
 * Outlook connection following categories…", issue 2210): a message carrying
 * `Cockpit`, or a category that names a Panel (`watching.ts`), brings in its
 * conversation as one Item that follows it, keyed `conversation:` as the flag's
 * is. Each watched name is listed in turn. A name newly watched (a Panel made or
 * renamed to it) is recorded as already seen on the first complete listing that
 * holds it (`watched` in the state), so the mail already carrying it brings
 * nothing in. A listing the run's calls end part-way (about 4,400 marked
 * messages) still brings in what it read of the names baselined, but is not
 * reported complete and prunes nothing, so what it did not reach is neither
 * closed nor read again.
 */

/** How many messages Graph is asked for at a time: a listing reads only ids, so a page costs one call whatever its size. */
const PAGE_SIZE = 100;

/**
 * How many messages already in one run reports the names or due day of (the two share this budget): each report is a
 * round trip to the host, which counts against the 1,000 calls to Cloudflare's
 * own services an invocation is allowed, and the first run after names were
 * reported at all reports every message listed. The rest wait for the next run,
 * which the run's answer brings forward.
 */
export const NAMES_REPORTED_PER_RUN = 400;

/**
 * How many of a run's calls a category listing leaves for what it finds: it stops
 * reading pages once only this many are left, so a mailbox with more marked messages
 * than a run can list still brings in what has arrived (reading a message in full,
 * with its conversation, takes three calls). A listing stopped here is not complete.
 */
export const CALLS_LEFT_FOR_ARRIVALS = 8;

/** The choice a connection that holds none follows: the flag, which is offered to start. */
const DEFAULT_CHOICE: Mark = 'flag';

/**
 * Where bringing in one connection's messages has got to: this connector's
 * private state, kept by the host as an opaque blob. `seen` is the last
 * listing a run finished with - minus any message it did not get to read -
 * under the mark `choice` names.
 */
export interface OutlookState {
  /** The choice this was kept under; a connection now following another starts over. */
  readonly choice: Mark;
  /**
   * Whether one complete listing has been recorded under `choice`. A state with
   * none (a new connection, or one switched to another mark) brings nothing in
   * until it is: the first complete listing is the baseline, recorded as already
   * seen, so a mark made before connecting never arrives.
   */
  readonly baselined: boolean;
  readonly seen: string[];
  /**
   * The names last reported for each message in `seen`, so a set unchanged
   * at a re-read is not reported again. A message with none kept - every one
   * from before names were reported - is reported at its next re-read.
   */
  readonly names?: Record<string, string[]>;
  /**
   * Following the flag: the day last reported as due for each conversation (or
   * message) that has one, so a day unchanged at a re-read is not reported
   * again. Saved only once the host took the report, so one that failed is
   * reported again next run. A day that is removed keeps its entry: nothing is
   * reported for it, and the same day put back is not news.
   */
  readonly due?: Record<string, string>;
  /**
   * Following the flag: the flagged messages whose conversation was brought in
   * (or was followed already), so a run does not read them again. Like `seen`,
   * only what the last listing still held.
   */
  readonly read?: string[];
  /** Following the flag: where the next read of received mail starts. */
  readonly turnsSince?: string;
  /**
   * The addresses the mailbox was seen sending from - the senders of messages
   * in Sent Items, as compared - so the alias's copy of a mail you sent counts
   * as yours even where its Sent Items copy is not in the same read (issue 1760).
   * At most `SEND_FROM_KEPT`.
   */
  readonly sendsFrom?: string[];
  /**
   * Following the category: the names (by `nameKey`) whose first complete listing
   * is recorded, so a name not among them is baselined at the next complete
   * listing and brings nothing in before. Absent in a state kept before names:
   * `Cockpit` alone, which every such connection listed.
   */
  readonly watched?: string[];
  /**
   * Following the category: the categories *Done* took off each message of an Item
   * by its source id, which a reopen puts back. Kept by `mirrorOpenStates`, and
   * carried through by every run.
   */
  readonly took?: Record<string, TookOff>;
}

/** How many addresses a mailbox is remembered sending from: a person sends from a few. */
export const SEND_FROM_KEPT = 20;

/**
 * The addresses kept for the next check: the last `SEND_FROM_KEPT` learned,
 * so a newly learned address displaces the oldest rather than being dropped.
 */
export function sendsFromKept(addresses: Iterable<string>): string[] {
  return [...addresses].slice(-SEND_FROM_KEPT);
}

/** The saved state, read - or a fresh one where there is none, it is unreadable, or it was kept under another choice. */
export function stateIn(saved: unknown, choice: Mark): OutlookState {
  const held = (saved ?? {}) as Partial<OutlookState>;
  if (held.choice !== choice || !Array.isArray(held.seen)) return { choice, baselined: false, seen: [], names: {}, due: {} };
  const names: Record<string, string[]> = {};
  if (held.names && typeof held.names === 'object') {
    for (const [id, set] of Object.entries(held.names)) {
      if (Array.isArray(set) && set.every((one) => typeof one === 'string')) names[id] = set;
    }
  }
  const due: Record<string, string> = {};
  if (held.due && typeof held.due === 'object') {
    for (const [key, day] of Object.entries(held.due)) if (typeof day === 'string') due[key] = day;
  }
  const ids = (list: unknown) => (Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string' && id.length > 0) : []);
  const took = tookIn(held.took);
  const watched =
    choice === 'category' && Array.isArray(held.watched)
      ? [...new Set(held.watched.filter((name): name is string => typeof name === 'string' && name.length > 0).map(nameKey))]
      : null;
  return {
    choice,
    // A state kept before baselines were recorded already holds a listing.
    baselined: true,
    ...(watched ? { watched } : {}),
    ...(took ? { took } : {}),
    seen: ids(held.seen),
    names,
    due,
    read: ids(held.read),
    ...(typeof held.turnsSince === 'string' && Number.isFinite(Date.parse(held.turnsSince)) ? { turnsSince: held.turnsSince } : {}),
    ...(Array.isArray(held.sendsFrom) ? { sendsFrom: sendsFromKept(ids(held.sendsFrom)) } : {}),
  };
}

/** Whether two name sets hold the same names, in whatever order. */
function sameNames(one: readonly string[], other: readonly string[]): boolean {
  if (one.length !== other.length) return false;
  const sorted = [...other].sort();
  return [...one].sort().every((name, at) => name === sorted[at]);
}

export async function syncMailbox(host: ConnectorHost, config: OutlookConnectorConfig): Promise<SyncAnswer | void> {
  const mark = host.choice === null ? DEFAULT_CHOICE : markOf(host.choice);
  const byCategory = mark === 'category';
  const mailbox = await mailboxOf(host, config);
  const state = stateIn(await host.getState(), mark);
  const now = config.now ?? (() => new Date());
  // Your Cockpit alias, and the addresses you were seen sending from: what makes a message yours outside Sent Items (issue 1760).
  const alias = host.ownAlias ?? null;
  const sendsFrom = new Set(state.sendsFrom ?? []);

  let listing: Listing;
  let watching: Watching = { naming: [], listed: true };
  try {
    // Following the category, what is watched is read first: the category list, and which of its names name a Panel.
    if (byCategory) watching = await watchingOf(host, mailbox);
    listing = await list(mailbox, mark, byCategory ? watchedNames(watching) : []);
  } catch (error) {
    // Nothing is reported or kept for a listing that did not finish.
    if (error instanceof OutOfCalls) return { moreToDo: true };
    // Microsoft not answering this time (a 429, a 503) is a blip, logged and
    // left for the next run, where a thrown error would put "Failing" on the
    // Connections window for five minutes. What is wrong for good still throws.
    if (error instanceof NotAnswering) {
      host.log('warn', 'an Outlook connection could not be checked this time', { cause: error.message });
      return;
    }
    throw error;
  }

  // The names watched, by `nameKey`: `Cockpit` where the category list could not be read.
  const watchedKeys: ReadonlySet<string> = byCategory ? new Set(watchedNames(watching).map(nameKey)) : COCKPIT_ONLY;
  // A listing that was read to its end, and from a category list that was read, is what closes and prunes.
  // A list Microsoft refused (a connection made before the permission was asked for) is no loss where no name beyond `Cockpit` was ever
  // brought in: the `Cockpit` listing is then the whole of what the connection follows, as it always was.
  const onlyCockpitKnown = (state.watched ?? [...COCKPIT_ONLY]).every((name) => COCKPIT_ONLY.has(name));
  const exact = listing.complete && (watching.listed || (watching.refused === true && onlyCockpitKnown));

  if (!state.baselined) {
    // A listing cut short saves nothing, so the next run starts the baseline again.
    if (!listing.complete) return { moreToDo: true };
    return recordBaseline(host, mark, listing, now, watchedKeys, exact);
  }

  const known = new Set(state.seen);
  const readBefore = new Set(state.read ?? []);
  // The names already baselined: a category connection saved before names watches `Cockpit` alone, as it always did.
  const baselined = new Set(byCategory ? (state.watched ?? [...COCKPIT_ONLY]) : []);
  const runStart = now();
  const done = new Set<string>();
  // The messages `done` holds only because they carry a newly watched name: nothing was brought in or joined for them.
  const baselinedOnly = new Set<string>();
  // Whether the bringing in ran to its end, which is what makes a newly watched name baselined.
  let broughtInAll = false;
  // What each message's names were last reported as, this run's reports added.
  const reported: Record<string, string[]> = { ...state.names };
  // The day last reported as due for each Item, this run's reports added.
  const dueReported: Record<string, string> = { ...state.due };
  let moreToDo = !listing.complete;
  // A message already in whose categories changed since the last report:
  // the listing reads them every run, so this costs no call (issue 1146).
  let reports = 0;
  // The conversations open Items follow.
  const followed = new Set(await host.followedConversations());
  // Each Item's names: a message's own, or the union of the names of the messages of the conversation its Item follows.
  const keyOf = (messageId: string) => (known.has(messageId) ? messageId : conversationKey(listing.conversations[messageId]!));

  // Following the flag, the messages of a followed conversation that carry a category naming a Panel give it names too, which
  // the flagged messages alone would not ("Filing reads the categories of every message of a followed conversation").
  const named = new Map<string, { conversation: string; categories: readonly string[] }>();
  for (const messageId of listing.messageIds) named.set(messageId, { conversation: listing.conversations[messageId]!, categories: listing.categories[messageId] ?? [] });
  const joined = new Set(listing.messageIds.map((messageId) => listing.conversations[messageId]!));
  // Whether every name was read: a listing cut short, or a category list not read, leaves names out that a report must not take away.
  let wholeNames = listing.complete && (watching.listed || (watching.refused === true && onlyCockpitKnown));
  if (!byCategory && (followed.size > 0 || joined.size > 0)) {
    try {
      const reading = await watchingOf(host, mailbox);
      const extra = reading.naming.length > 0 ? await list(mailbox, 'category', reading.naming, listing.deletedItems) : null;
      // A list Microsoft refused gives no extra names, which is what such a connection always had: the names read are the whole.
      wholeNames = listing.complete && (reading.listed || reading.refused === true) && (extra?.complete ?? true);
      if (extra && !extra.complete) moreToDo = true;
      for (const messageId of extra?.messageIds ?? []) {
        const conversationId = extra!.conversations[messageId]!;
        if (named.has(messageId) || !(followed.has(conversationId) || joined.has(conversationId))) continue;
        named.set(messageId, { conversation: conversationId, categories: extra!.categories[messageId] ?? [] });
      }
    } catch (error) {
      wholeNames = false;
      if (error instanceof OutOfCalls) moreToDo = true;
      else if (error instanceof NotAnswering) {
        host.log('warn', 'the categories of an Outlook mailbox could not be read this time', { cause: error.message });
      } else throw error;
    }
  }
  const namesByItem = new Map<string, Set<string>>();
  const namesOfConversation = new Map<string, Set<string>>();
  for (const [messageId, one] of named) {
    const mine = namesOf(one.categories, mark);
    const whole = namesOfConversation.get(one.conversation) ?? new Set<string>();
    for (const name of mine) whole.add(name);
    namesOfConversation.set(one.conversation, whole);
    // The Item a message's names go to, where one is in already: one made of this message alone, or the one following its conversation.
    const itemKey = known.has(messageId) && listing.conversations[messageId] !== undefined ? messageId : readBefore.has(messageId) || followed.has(one.conversation) ? conversationKey(one.conversation) : null;
    if (itemKey === null) continue;
    const set = namesByItem.get(itemKey) ?? new Set<string>();
    for (const name of mine) set.add(name);
    namesByItem.set(itemKey, set);
  }
  for (const [sourceId, set] of namesByItem) {
    const before = reported[sourceId];
    // What could not be read this time is not taken away: only what is read now is added to what was reported.
    const names = wholeNames || !before ? [...set] : [...new Set([...before, ...set])];
    if (before && sameNames(before, names)) continue;
    if (reports === NAMES_REPORTED_PER_RUN) {
      moreToDo = true;
      break;
    }
    reports += 1;
    await host.reportNames({ sourceId, names, ...(byCategory ? { followed: COCKPIT_CATEGORY } : {}) });
    reported[sourceId] = names;
  }
  // The earliest day a flag is due among the flagged messages each Item holds.
  const earliest = (ids: Iterable<string>): Map<string, string> => {
    const days = new Map<string, string>();
    for (const messageId of ids) {
      const day = listing.dueDays[messageId];
      const key = keyOf(messageId);
      if (day && (!days.has(key) || day < days.get(key)!)) days.set(key, day);
    }
    return days;
  };
  // Reported for an Item already in: a day that differs from the last reported, a removed day being nothing to report.
  // An Item with no entry yet takes today's day as where it starts ('' for none) and reports nothing, so one brought in before days were read keeps its date.
  const already = listing.messageIds.filter((id) => known.has(id) || readBefore.has(id));
  const days = earliest(already);
  for (const messageId of already) {
    const key = keyOf(messageId);
    if (dueReported[key] === undefined) dueReported[key] = days.get(key) ?? '';
  }
  for (const [sourceId, day] of days) {
    if (dueReported[sourceId] === day) continue;
    if (reports === NAMES_REPORTED_PER_RUN) {
      moreToDo = true;
      break;
    }
    reports += 1;
    await host.reportDueDay({ sourceId, dueDay: day });
    dueReported[sourceId] = day;
  }
  // What a conversation not brought in yet is due, from every flagged message of it.
  const newDays = earliest(listing.messageIds.filter((id) => !known.has(id) && !readBefore.has(id)));
  let turnsSince = state.turnsSince;
  let turnsOutOfCalls = false;
  try {
    let folders: Folders | null = null;
    const foldersNow = async () => (folders ??= await foldersOf(mailbox, listing.deletedItems));
    // Turns first, so a reply that arrives with a mark moves the status
    // before the conversation is read as where things stand.
    if (followed.size > 0) {
      const since = state.turnsSince ?? new Date(runStart.getTime() - OVERLAP_MS).toISOString();
      const turns = await reportTurnsSince(host, mailbox, await foldersNow(), followed, since, runStart, alias, sendsFrom, mailbox.address);
      turnsSince = turns.next;
      for (const address of turns.sendFrom) sendsFrom.add(address);
      if (turns.moreToDo) {
        moreToDo = true;
        turnsOutOfCalls = true;
      } else {
        // Once the turns are reported, so a draft sent and read as a turn this run is no longer waited on.
        // A draft that could not be read this time is read next run, and must not stop the marked mail being brought in.
        try {
          await checkDrafts(host, mailbox, listing.deletedItems, foldersNow);
        } catch (error) {
          if (error instanceof OutOfCalls) moreToDo = true;
          else if (error instanceof NotAnswering) {
            host.log('warn', 'an Outlook connection could not check its drafts this time', { cause: error.message });
          } else throw error;
        }
      }
    } else {
      turnsSince = new Date(runStart.getTime() - OVERLAP_MS).toISOString();
    }
    // A run out of calls reading turns leaves the bringing in to the next.
    if (!turnsOutOfCalls) {
      for (const messageId of listing.messageIds) {
        if (known.has(messageId) || readBefore.has(messageId)) continue;
        // A name newly watched is recorded as seen: mail carrying only such names brings nothing in, and is not read again.
        if (byCategory && !watchedAmong(listing.categories[messageId] ?? [], watchedKeys).some((name) => baselined.has(nameKey(name)))) {
          if (exact) {
            done.add(messageId);
            baselinedOnly.add(messageId);
            // Its names are what its conversation's Item was last told, so a later run reports only a change.
            const key = conversationKey(listing.conversations[messageId]!);
            if (!followed.has(listing.conversations[messageId]!) && reported[key] === undefined) reported[key] = [...(namesOfConversation.get(listing.conversations[messageId]!) ?? [])];
          }
          continue;
        }
        const conversationId = listing.conversations[messageId]!;
        if (!followed.has(conversationId)) {
          const dueDay = newDays.get(conversationKey(conversationId));
          const names = [...(namesOfConversation.get(conversationId) ?? [])];
          const brought = await bringInConversation(host, mailbox, mark, listing.deletedItems, watchedKeys, messageId, foldersNow, now, dueDay, names, alias, sendsFrom);
          // Only once it was brought in: another marked message of it must not be skipped for one that was gone.
          if (brought) {
            reported[conversationKey(conversationId)] = brought;
            dueReported[conversationKey(conversationId)] = dueDay ?? '';
            followed.add(conversationId);
          }
        } else if (dueReported[conversationKey(conversationId)] === undefined) {
          // Joins an Item that is already followed: its day is not the baseline, and is reported next run.
          dueReported[conversationKey(conversationId)] = '';
        }
        done.add(messageId);
      }
      broughtInAll = true;
    }
  } catch (error) {
    // What was emitted stands and is kept; a failed emit is not caught here,
    // and keeps nothing, so the same ids are read and found known next run.
    if (error instanceof OutOfCalls) moreToDo = true;
    else if (error instanceof NotAnswering) {
      host.log('warn', 'an Outlook connection could not be read to the end this time', { cause: error.message });
    } else throw error;
  }

  // A message with no Item of its own is listed as its conversation, which
  // closes when no message in it is marked any more. A listing cut short, or from
  // a category list that could not be read, closes nothing: what it did not reach
  // is not known to have lost its mark.
  const sourceIds = [...new Set(listing.messageIds.map(keyOf))];
  if (exact) {
    await host.reportCompleteListing({
      choice: mark,
      sourceIds,
      // What the check's line says it listed: the messages marked, however many conversations they are in.
      ...(sourceIds.length === listing.messageIds.length ? {} : { count: listing.messageIds.length }),
    });
  }
  // Only what was read joins what was known: a message the run did not get to
  // stays unseen, and is read first thing next run. A listing that was not read to
  // its end prunes nothing.
  const seen = exact ? listing.messageIds.filter((messageId) => known.has(messageId)) : [...state.seen];
  const read = exact ? listing.messageIds.filter((id) => readBefore.has(id) || done.has(id)) : [...new Set([...(state.read ?? []), ...done])];
  // A conversation marked again has nothing left to put back.
  const took = { ...(state.took ?? {}) };
  for (const messageId of done) if (!baselinedOnly.has(messageId)) delete took[conversationKey(listing.conversations[messageId]!)];
  const kept = new Set([...seen, ...read].map(keyOf));
  await host.setState({
    choice: mark,
    baselined: true,
    seen,
    names: exact
      ? Object.fromEntries([...kept].flatMap((key) => (reported[key] ? [[key, reported[key]]] : [])))
      : reported,
    ...(!byCategory
      ? { due: Object.fromEntries([...kept].flatMap((key) => (dueReported[key] !== undefined ? [[key, dueReported[key]]] : []))) }
      : {}),
    read,
    ...(turnsSince ? { turnsSince } : {}),
    ...(byCategory ? { watched: exact && broughtInAll ? [...watchedKeys] : (state.watched ?? [...COCKPIT_ONLY]) } : {}),
    ...(Object.keys(took).length > 0 ? { took } : {}),
    ...(sendsFrom.size > 0 ? { sendsFrom: sendsFromKept(sendsFrom) } : {}),
  } satisfies OutlookState);
  return moreToDo ? { moreToDo: true } : undefined;
}

/**
 * The first complete listing under a mark: everything on it is recorded as
 * already seen, with the names and due days it carries, and nothing is brought
 * in. The listing is still reported complete, so what an earlier mark brought in
 * and has lost it is closed - unless the category list could not be read, when
 * the names it would have named are not listed and nothing is known to be lost.
 */
async function recordBaseline(
  host: ConnectorHost,
  mark: Mark,
  listing: Listing,
  now: () => Date,
  watchedKeys: ReadonlySet<string>,
  exact: boolean,
): Promise<undefined> {
  const keyOf = (messageId: string) => conversationKey(listing.conversations[messageId]!);
  const names: Record<string, string[]> = {};
  const due: Record<string, string> = {};
  for (const messageId of listing.messageIds) {
    const key = keyOf(messageId);
    names[key] = [...new Set([...(names[key] ?? []), ...namesOf(listing.categories[messageId] ?? [], mark)])];
    // The earliest day among the Item's flagged messages, '' for none: the baseline for a day reported later.
    const day = listing.dueDays[messageId];
    if (mark === 'flag' && (due[key] === undefined || (day && (due[key] === '' || day < due[key]!)))) due[key] = day ?? due[key] ?? '';
  }
  const sourceIds = [...new Set(listing.messageIds.map(keyOf))];
  if (exact) {
    await host.reportCompleteListing({
      choice: mark,
      sourceIds,
      ...(sourceIds.length === listing.messageIds.length ? {} : { count: listing.messageIds.length }),
    });
  }
  await host.setState({
    choice: mark,
    baselined: true,
    seen: [],
    names,
    ...(mark === 'flag' ? { due } : {}),
    read: listing.messageIds,
    turnsSince: new Date(now().getTime() - OVERLAP_MS).toISOString(),
    ...(mark === 'category' ? { watched: [...watchedKeys] } : {}),
  } satisfies OutlookState);
}

interface Listing {
  readonly deletedItems: string;
  readonly messageIds: string[];
  /** Each listed message's categories, as the listing read them. */
  readonly categories: Record<string, string[]>;
  /** Each listed message's conversation. */
  readonly conversations: Record<string, string>;
  /** The day each flagged message's flag is due, where it has one. */
  readonly dueDays: Record<string, string>;
  /**
   * Whether every page of the listing was read. Only a category listing can be
   * cut short, by the run's calls (about 4,400 messages): what it read is still
   * used, but it closes nothing and prunes nothing. The flag's never is - it
   * throws, and the run answers that there is more to do.
   */
  readonly complete: boolean;
}

/**
 * Every message carrying the mark outside Deleted Items, or an error where the
 * listing could not be finished. A category listing reads each of `names` in
 * turn, a message carrying several once.
 */
async function list(mailbox: Mailbox, mark: Mark, names: readonly string[], knownDeletedItems?: string): Promise<Listing> {
  const deletedItems = knownDeletedItems ?? deletedItemsIn(await mailbox.get('mailFolders/deleteditems?$select=id'));
  if (!deletedItems) throw new Error('Microsoft gave no Deleted Items folder for this mailbox');

  const messageIds = new Set<string>();
  const categories: Record<string, string[]> = {};
  const conversations: Record<string, string> = {};
  const dueDays: Record<string, string> = {};
  const watched = mark === 'flag' ? COCKPIT_ONLY : new Set(names.map(nameKey));
  const filters = mark === 'flag' ? [markFilter('flag')] : names.map(categoryFilter);
  let complete = true;
  try {
    for (const filter of filters) {
      let next: string | null = `messages?$filter=${encodeURIComponent(filter)}&$select=${LIST_FIELDS}&$top=${PAGE_SIZE}`;
      while (next) {
        if (mark === 'category' && mailbox.callsLeft <= CALLS_LEFT_FOR_ARRIVALS) {
          complete = false;
          next = null;
          break;
        }
        const page = messagePage(await mailbox.get(next), mark, deletedItems, watched);
        for (const messageId of page.messageIds) messageIds.add(messageId);
        Object.assign(categories, page.categories);
        Object.assign(conversations, page.conversations);
        Object.assign(dueDays, page.dueDays);
        next = page.nextLink;
      }
    }
  } catch (error) {
    if (mark === 'flag' || !(error instanceof OutOfCalls)) throw error;
    complete = false;
  }
  return { deletedItems, messageIds: [...messageIds], categories, conversations, dueDays, complete };
}

/**
 * Reads one marked message and its conversation whole, and offers the
 * conversation as one titled Task that follows it - the message's subject,
 * sender, text and link, and where the conversation stands. The host's
 * `already-known` means the conversation was an Item before (done, or no longer
 * followed), which is reported reopened. A message gone, unmarked or binned
 * since the listing is left alone: the listing the next run makes decides.
 * `names` are those the listing found on the conversation's messages.
 */
async function bringInConversation(
  host: ConnectorHost,
  mailbox: Mailbox,
  mark: Mark,
  deletedItems: string,
  watched: ReadonlySet<string>,
  messageId: string,
  foldersNow: () => Promise<Folders>,
  now: () => Date,
  dueDay: string | undefined,
  names: string[],
  alias: string | null,
  sendsFrom: Set<string>,
): Promise<string[] | null> {
  const answer = await mailbox.get(`messages/${encodeURIComponent(messageId)}?$select=${READ_FIELDS}`, { bodyAsText: true });
  const message = messageFrom(answer, mark, deletedItems, watched);
  if (!message) return null;
  const whole = await conversationMessages(mailbox, message.conversationId, await foldersNow(), alias, sendsFrom);
  for (const address of sendFromAddresses(whole)) sendsFrom.add(address);
  const conversation = standingOf(whole, message.conversationId, alias, sendsFrom, mailbox.address);
  const sourceId = conversationKey(message.conversationId);
  const itemNames = [...new Set([...namesOf(message.categories, mark), ...names])];
  const filing = await host.emitItem({
    sourceId,
    sourceLink: message.link,
    sender: message.sender,
    sourceTimestamp: message.receivedAt,
    capturedMessage: message.text,
    title: message.title,
    ...(message.titleIsAll ? { titleIsAll: true as const } : {}),
    choice: mark,
    names: itemNames,
    ...(mark === 'category' ? { followed: COCKPIT_CATEGORY } : {}),
    ...(dueDay ? { dueDay } : {}),
    ...(conversation ? { conversation } : {}),
  });
  if (filing === 'already-known') {
    await host.emitSourceStateChange({ sourceId, change: 'reopened', observedAt: now().toISOString() });
    // The reopen gives the connection's days first; the flag's day replaces them while the date is still the connection's.
    if (dueDay) await host.reportDueDay({ sourceId, dueDay });
  }
  return itemNames;
}
