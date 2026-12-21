import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { panelTakesItems, TITLE_LENGTH, itemCategorySchema } from '@cockpit/shared';
import { DIGEST_EMAILS_MOST, DIGEST_READ_DAYS } from '@cockpit/shared/digest';
import { nextDigestStart } from '../domain/digest-time.js';
import { itemDescriptionOf, itemTitleOf, webAddressOf } from '../domain/story-text.js';
import { READING_DIGEST } from '../domain/named-sources.js';
import type { AccountDb } from './client.js';
import { runCommand } from './command-service.js';
import {
  addedSourcesOf,
  categoriesOf,
  cursorOf,
  digestRow,
  readingConnections,
  startLooks,
  STOPPED,
  underWay,
  type ConnectorFacts,
} from './digest.js';
import { dismissOldStories, tasteForTheChoice } from './digest-stories.js';
import { storiesToSummarise } from './digest-summaries.js';
import { addedPlacesOf, placesPending } from './digest-places.js';
import { takeTurns } from '../domain/digest-turns.js';
import type { Taste } from '../domain/digest-taste.js';
import { getItem, getWorkspace, listPanelsInWorkspace, listWorkspaces } from './repo.js';
import { commands, connectorAccounts, digestEditions, digestMailboxes, digestRuns, digests, digestStories, digestSources } from './schema.js';

/**
 * The reading digest's morning: a run the store starts, watches and ends, with the queue doing each step ("Reading digest: nothing
 * reads the newsletters you added…", issue 2446). One run is open for a Workspace at a time (a unique index says so), and it is at
 * one step: `look`, `split` or `choose`. The store decides what is next and the queue carries one step at a time, so a step that
 * dies is queued again when its 20 minutes run out and finds its rows already there.
 *
 * **Nothing here names a connector**, and **nothing here writes an email's text**: the Worker reads it, and what it gives the store is
 * the stories Claude made of it. Names, subjects and words never go in the command log or an announcement: a line says how many.
 */

export type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];
export type RunRow = typeof digestRuns.$inferSelect;

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** A step that has made no progress for this long is queued again. */
const LEASE = 20 * MINUTE;
/** A run still open after this long ends as failed, and the next morning covers it. */
const GIVE_UP_AFTER = 3 * HOUR;
/** An email is given up for good after this many mornings. */
const MORNINGS = 3;
/** How many stories the choice is shown as new, and as earlier ones, and how far back the earlier ones reach. */
const NEW_STORIES_MOST = 400;
const EARLIER_STORIES_MOST = 300;
const EARLIER_DAYS = 14;
/** How many emails one message marks as read. */
const MARKED_AT_ONCE = 200;
/** SQLite takes at most this many bound values in a statement. */
const CHUNK = 50;

/** What the queue carries for a run. Each names the Workspace and what it is about, never a word of any email. */
export type DigestMessage =
  | { kind: 'look-for-newsletters'; workspaceId: string; sourceAccountId: string; lookId: string; page: null }
  | { kind: 'split-a-newsletter'; workspaceId: string; runId: string; editionId: string }
  | { kind: 'read-places'; workspaceId: string; runId: string }
  | { kind: 'choose-stories'; workspaceId: string; runId: string }
  | { kind: 'mark-newsletters-read'; workspaceId: string; sourceAccountId: string }
  | { kind: 'summarise-a-story'; workspaceId: string; storyId: string };

function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < list.length; at += CHUNK) out.push(list.slice(at, at + CHUNK));
  return out;
}

function openRunOf(db: AccountDb | InATransaction, tenantId: string, workspaceId: string): RunRow | undefined {
  return db
    .select()
    .from(digestRuns)
    .where(and(eq(digestRuns.tenantId, tenantId), eq(digestRuns.workspaceId, workspaceId), isNull(digestRuns.endedAt)))
    .get();
}

/** What a run did, as the command log says it: counts only, so a tab that is open reads the Workspace again. */
export function logRun(tx: InATransaction, tenantId: string, workspaceId: string, said: Record<string, number | boolean | string>, now: Date): void {
  const at = now.toISOString();
  tx.insert(commands)
    .values({ commandId: crypto.randomUUID(), tenantId, workspaceId, name: 'digest_run', payload: JSON.stringify(said), issuedAt: at, receivedAt: at })
    .run();
}

function panelIsLive(db: AccountDb | InATransaction, tenantId: string, workspaceId: string, panelId: string | null): boolean {
  if (panelId === null) return false;
  return listPanelsInWorkspace(db as AccountDb, tenantId, workspaceId).some((one) => one.id === panelId && panelTakesItems(one));
}

// --- starting ---------------------------------------------------------------

export type DigestStart = { started: true; runId: string; messages: DigestMessage[] } | { started: false; why: string };

/**
 * Starts the digest of one Workspace: the run, and a look through every mailbox that reads newsletters and is not being looked
 * through, however lately it was. Refused, with the reason, where the digest is off, its Panel is gone, no mailbox is connected, no
 * newsletter is added, or a run is open already. **The timer, *Turn on* and the local address all come here**, so each makes the same digest.
 */
export function startDigestRun(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  connectors: ConnectorFacts,
  reason: 'morning' | 'by-hand',
  now: Date,
): DigestStart {
  return db.transaction((tx) => {
    const inside = tx as unknown as AccountDb;
    if (!getWorkspace(inside, tenantId, workspaceId)) return { started: false, why: 'This Workspace is gone' };
    const row = digestRow(inside, tenantId, workspaceId);
    if (!row || row.turnedOnAt === null) return { started: false, why: 'The digest is off' };
    if (!panelIsLive(inside, tenantId, workspaceId, row.panelId)) return { started: false, why: 'The digest’s Panel is gone' };
    const connections = readingConnections(inside, tenantId, workspaceId, connectors);
    const places = addedPlacesOf(inside, tenantId, workspaceId);
    if (connections.length === 0 && places === 0) return { started: false, why: 'No mailbox that reads newsletters is connected' };
    // Stories left where the digest put them for 5 days go first, whether or not this morning brings any mail ("Reading digest: unread
    // stories pile up…", issue 2448). Not while the digest is off or paused, which returned above; one made again is found already done.
    const dismissed = dismissOldStories(inside, tenantId, workspaceId, row.timeZone, now);
    if (dismissed > 0) logRun(tx, tenantId, workspaceId, { dismissed }, now);
    if (addedSourcesOf(inside, tenantId, workspaceId) === 0 && places === 0) return { started: false, why: 'No place or newsletter is added' };
    if (openRunOf(tx, tenantId, workspaceId)) return { started: false, why: 'A digest is being made already' };
    const runId = crypto.randomUUID();
    tx.insert(digestRuns)
      .values({
        id: runId,
        tenantId,
        workspaceId,
        reason,
        step: 'look',
        startedAt: now.toISOString(),
        leaseUntil: new Date(now.getTime() + LEASE).toISOString(),
        // With no place on the list there is nothing to wait for.
        placesReadAt: places === 0 ? now.toISOString() : null,
      })
      .run();
    const looks = startLooks(inside, tenantId, workspaceId, connectors, now, { again: true });
    logRun(tx, tenantId, workspaceId, { started: true }, now);
    const messages: DigestMessage[] = looks.map((one) => ({ kind: 'look-for-newsletters' as const, workspaceId, sourceAccountId: one.sourceAccountId, lookId: one.lookId, page: null }));
    if (places > 0) messages.push({ kind: 'read-places', workspaceId, runId });
    // With no mailbox to look through nothing else will move the run on: it goes on at once, to wait for its places. Where every look
    // was under way already, their ends queue the splits.
    if (connections.length === 0) messages.push(...settle(tx, openRunOf(tx, tenantId, workspaceId)!, connectors, now, false));
    return { started: true, runId, messages };
  });
}

/** The digests whose time has come, as `[workspaceId, outcome]`, each with its next start worked out from its zone. */
export function startDueDigests(db: AccountDb, tenantId: string, connectors: ConnectorFacts, now: Date): { workspaceId: string; start: DigestStart }[] {
  const due = db
    .select()
    .from(digests)
    .where(and(eq(digests.tenantId, tenantId), isNotNull(digests.turnedOnAt), or(isNull(digests.nextAt), lte(digests.nextAt, now.toISOString()))))
    .orderBy(asc(digests.createdAt), asc(digests.id))
    .all();
  return due.map((row) => {
    const start = startDigestRun(db, tenantId, row.workspaceId, connectors, 'morning', now);
    // The next one is the next 05:00 where the person is, a missed morning being covered by this one.
    db.update(digests)
      .set({ nextAt: nextDigestStart(now, row.timeZone).toISOString() })
      .where(and(eq(digests.tenantId, tenantId), eq(digests.id, row.id)))
      .run();
    return { workspaceId: row.workspaceId, start };
  });
}

// --- the account's timer ----------------------------------------------------

/** When the timer next has digest work to do: the next start of a digest that is on, or the end of an open run's 20 minutes. */
export function digestWakesAt(db: AccountDb, tenantId: string, canRead: boolean): number | null {
  let earliest: number | null = null;
  const take = (at: string) => {
    const time = Date.parse(at);
    if (earliest === null || time < earliest) earliest = time;
  };
  const run = db
    .select({ leaseUntil: digestRuns.leaseUntil })
    .from(digestRuns)
    .where(and(eq(digestRuns.tenantId, tenantId), isNull(digestRuns.endedAt)))
    .orderBy(asc(digestRuns.leaseUntil))
    .get();
  if (run) take(run.leaseUntil);
  if (canRead) {
    const due = db
      .select({ nextAt: digests.nextAt })
      .from(digests)
      .where(and(eq(digests.tenantId, tenantId), isNotNull(digests.turnedOnAt)))
      .all();
    for (const one of due) take(one.nextAt ?? new Date(0).toISOString());
  }
  return earliest;
}

/**
 * What the timer does when it fires: queues again the step of every run whose 20 minutes ran out, ends one open for 3 hours, and
 * starts the digests that are due. Returns what the queue is to carry, for the store to send.
 */
export function digestTimerWork(
  db: AccountDb,
  tenantId: string,
  connectors: ConnectorFacts,
  canRead: boolean,
  now: Date,
): { workspaceId: string; message: DigestMessage }[] {
  const out: { workspaceId: string; message: DigestMessage }[] = [];
  const stalled = db
    .select()
    .from(digestRuns)
    .where(and(eq(digestRuns.tenantId, tenantId), isNull(digestRuns.endedAt), lte(digestRuns.leaseUntil, now.toISOString())))
    .all();
  for (const run of stalled) {
    const messages = db.transaction((tx) => settle(tx, run, connectors, now, true));
    for (const message of messages) out.push({ workspaceId: run.workspaceId, message });
  }
  if (canRead) {
    for (const one of startDueDigests(db, tenantId, connectors, now)) {
      if (one.start.started) for (const message of one.start.messages) out.push({ workspaceId: one.workspaceId, message });
    }
  }
  return out;
}

// --- moving a run on --------------------------------------------------------

/** Ends a run, the emails of it that were not split left to the next morning. Where it ended well, the emails it went through are due. */
function endRun(
  tx: InATransaction,
  run: RunRow,
  how: { failure: string | null; picked?: number; newsletters?: number },
  now: Date,
): DigestMessage[] {
  tx.update(digestRuns)
    .set({ endedAt: now.toISOString(), failure: how.failure, picked: how.picked ?? 0, newsletters: how.newsletters ?? 0 })
    .where(eq(digestRuns.id, run.id))
    .run();
  tx.update(digestEditions).set({ runId: null }).where(and(eq(digestEditions.runId, run.id), isNull(digestEditions.splitAt))).run();
  logRun(tx, run.tenantId, run.workspaceId, how.failure === null ? { ended: true, picked: how.picked ?? 0 } : { ended: true, failed: true }, now);
  if (how.failure !== null) return [];
  // Every email that was split and holds no story still waiting is due, whether or not a story was picked from it.
  tx.update(digestEditions)
    .set({ readState: 'due' })
    .where(
      and(
        eq(digestEditions.tenantId, run.tenantId),
        eq(digestEditions.workspaceId, run.workspaceId),
        isNotNull(digestEditions.splitAt),
        isNull(digestEditions.readState),
        // A post of a place is never marked as read: there is nothing at the site to mark.
        sql`NOT EXISTS (SELECT 1 FROM digest_sources WHERE digest_sources.id = ${digestEditions.sourceId} AND digest_sources.kind = 'place')`,
      ),
    )
    .run();
  return markingFor(tx, run.tenantId, run.workspaceId);
}

/** One marking for each connection that holds emails due. */
function markingFor(db: AccountDb | InATransaction, tenantId: string, workspaceId: string): DigestMessage[] {
  const connections = db
    .selectDistinct({ id: connectorAccounts.id })
    .from(digestEditions)
    .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
    .innerJoin(
      connectorAccounts,
      and(
        eq(connectorAccounts.tenantId, digestSources.tenantId),
        eq(connectorAccounts.workspaceId, digestSources.workspaceId),
        eq(connectorAccounts.connectorId, digestSources.connectorId),
        eq(connectorAccounts.externalAccountKey, digestSources.externalAccountKey),
      ),
    )
    .where(and(eq(digestEditions.tenantId, tenantId), eq(digestEditions.workspaceId, workspaceId), eq(digestEditions.readState, 'due'), isNotNull(digestSources.addedAt)))
    .orderBy(asc(connectorAccounts.id))
    .all();
  return connections.map((one) => ({ kind: 'mark-newsletters-read' as const, workspaceId, sourceAccountId: one.id }));
}

/**
 * After the last split: the choice where stories wait for one, and otherwise the end of the run, with 0 stories. `noneRead` is why
 * there are none where the run had emails and could split not one of them: that morning failed, and is not one without news.
 */
export function afterTheSplits(tx: InATransaction, run: RunRow, now: Date, noneRead: string | null = null): DigestMessage[] {
  // The choice is made once the mail is split and the places are read, whichever comes last: where the places are not, it waits for them.
  if (placesPending(tx, run)) {
    // The places are read last, so what went wrong with the mail is kept on the run for the end of that step (the run is not ended: it has no end time).
    tx.update(digestRuns)
      .set({ step: 'split', leaseUntil: new Date(now.getTime() + LEASE).toISOString(), ...(noneRead !== null ? { failure: noneRead } : {}) })
      .where(eq(digestRuns.id, run.id))
      .run();
    return [];
  }
  const waiting = tx
    .select({ id: digestStories.id })
    .from(digestStories)
    .innerJoin(digestEditions, eq(digestEditions.id, digestStories.editionId))
    .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
    .where(
      and(
        eq(digestStories.tenantId, run.tenantId),
        eq(digestStories.workspaceId, run.workspaceId),
        isNull(digestStories.chosenAt),
        // The choice is not shown the stories of a place taken off, so they are not a reason for it.
        sql`NOT (${digestSources.kind} = 'place' AND ${digestSources.addedAt} IS NULL)`,
      ),
    )
    .limit(1)
    .get();
  if (!waiting) return endRun(tx, run, { failure: noneRead }, now);
  tx.update(digestRuns)
    .set({ step: 'choose', leaseUntil: new Date(now.getTime() + LEASE).toISOString() })
    .where(eq(digestRuns.id, run.id))
    .run();
  return [{ kind: 'choose-stories', workspaceId: run.workspaceId, runId: run.id }];
}

const NONE_READ = 'None of the new newsletters could be read. The next digest tries again.';

/** The emails of a run's Workspace still to be split by it: its own, and what it takes up now. */
export function toSplit(tx: InATransaction, run: RunRow): { id: string }[] {
  return tx
    .select({ id: digestEditions.id })
    .from(digestEditions)
    .where(and(eq(digestEditions.tenantId, run.tenantId), eq(digestEditions.runId, run.id), isNull(digestEditions.splitAt)))
    .orderBy(desc(digestEditions.receivedAt), asc(digestEditions.id))
    .all();
}

/** Why the mailboxes could not be looked through, in words for a person. */
function mailboxFailure<T>(connections: readonly T[], rowOf: (one: T) => { failure: string | null } | undefined): string {
  return connections.map((one) => rowOf(one)?.failure).find((one) => one != null) ?? 'Your mailboxes could not be looked through';
}

/**
 * What the run is to do next, queued: after the looks, the splits of the emails it takes up; after the splits, the choice; and for
 * a step whose 20 minutes ran out (`stalled`), that step again. Ends the run where nothing more can come of it.
 */
function settle(tx: InATransaction, run: RunRow, connectors: ConnectorFacts, now: Date, stalled: boolean): DigestMessage[] {
  const messages = settleTheStep(tx, run, connectors, now, stalled);
  // A step that ran out its 20 minutes while the places were still being read is queued again with the rest.
  if (stalled) {
    const after = tx.select().from(digestRuns).where(eq(digestRuns.id, run.id)).get();
    if (after && after.endedAt === null && placesPending(tx, after)) messages.push({ kind: 'read-places', workspaceId: run.workspaceId, runId: run.id });
  }
  return messages;
}

function settleTheStep(tx: InATransaction, run: RunRow, connectors: ConnectorFacts, now: Date, stalled: boolean): DigestMessage[] {
  const inside = tx as unknown as AccountDb;
  if (stalled && now.getTime() - Date.parse(run.startedAt) > GIVE_UP_AFTER) {
    return endRun(tx, run, { failure: 'This morning’s digest took too long and was stopped. The next one covers it.' }, now);
  }
  const lease = new Date(now.getTime() + LEASE).toISOString();
  if (run.step === 'look') {
    const connections = readingConnections(inside, run.tenantId, run.workspaceId, connectors);
    const rows = tx
      .select()
      .from(digestMailboxes)
      .where(and(eq(digestMailboxes.tenantId, run.tenantId), eq(digestMailboxes.workspaceId, run.workspaceId)))
      .all();
    const rowOf = (one: { connectorId: string; externalAccountKey: string }) =>
      rows.find((row) => row.connectorId === one.connectorId && row.externalAccountKey === one.externalAccountKey);
    if (connections.some((one) => underWay(cursorOf(rowOf(one)?.cursor ?? null), now))) {
      // A look still stepping holds the run: its lease moves on, or the timer would fire again at once for the lease that ran out.
      tx.update(digestRuns).set({ leaseUntil: lease }).where(eq(digestRuns.id, run.id)).run();
      return [];
    }
    const looked = connections.filter((one) => {
      const row = rowOf(one);
      return row !== undefined && row.failure === null && row.cursor === null && row.lookedAt !== null;
    });
    if (looked.length === 0 && addedPlacesOf(inside, run.tenantId, run.workspaceId) > 0) {
      // No mail was looked through, and places can make a digest alone: it goes on without any. Where there are no stories, a mailbox that
      // could not be looked through is still said (kept on the run where the places are read last).
      return afterTheSplits(tx, run, now, connections.length > 0 ? mailboxFailure(connections, rowOf) : null);
    }
    if (looked.length === 0) {
      const why = connections.length === 0 ? 'No mailbox that reads newsletters is connected' : mailboxFailure(connections, rowOf);
      return endRun(tx, run, { failure: why }, now);
    }
    // Emails of the newsletters added, in a mailbox that was looked through, of the last 7 days and not split before: the newest 100.
    const since = new Date(now.getTime() - DIGEST_READ_DAYS * DAY).toISOString();
    const candidates = tx
      .select({
        id: digestEditions.id,
        connectorId: digestSources.connectorId,
        externalAccountKey: digestSources.externalAccountKey,
      })
      .from(digestEditions)
      .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
      .where(
        and(
          eq(digestEditions.tenantId, run.tenantId),
          eq(digestEditions.workspaceId, run.workspaceId),
          isNull(digestEditions.splitAt),
          lt(digestEditions.tries, MORNINGS),
          gt(digestEditions.receivedAt, since),
          or(isNull(digestEditions.runId), eq(digestEditions.runId, run.id)),
          isNotNull(digestSources.addedAt),
        ),
      )
      .orderBy(desc(digestEditions.receivedAt), asc(digestEditions.id))
      .all()
      .filter((one) => looked.some((mailbox) => mailbox.connectorId === one.connectorId && mailbox.externalAccountKey === one.externalAccountKey))
      .slice(0, DIGEST_EMAILS_MOST);
    for (const some of chunks(candidates.map((one) => one.id))) {
      tx.update(digestEditions).set({ runId: run.id }).where(inArray(digestEditions.id, some)).run();
    }
    if (candidates.length === 0) return afterTheSplits(tx, run, now);
    tx.update(digestRuns).set({ step: 'split', leaseUntil: lease }).where(eq(digestRuns.id, run.id)).run();
    return candidates.map((one) => ({ kind: 'split-a-newsletter' as const, workspaceId: run.workspaceId, runId: run.id, editionId: one.id }));
  }
  if (run.step === 'split') {
    if (!stalled) return [];
    const left = toSplit(tx, run);
    if (left.length === 0) return afterTheSplits(tx, run, now);
    tx.update(digestRuns).set({ leaseUntil: lease }).where(eq(digestRuns.id, run.id)).run();
    return left.map((one) => ({ kind: 'split-a-newsletter' as const, workspaceId: run.workspaceId, runId: run.id, editionId: one.id }));
  }
  if (!stalled) return [];
  tx.update(digestRuns).set({ leaseUntil: lease }).where(eq(digestRuns.id, run.id)).run();
  return [{ kind: 'choose-stories', workspaceId: run.workspaceId, runId: run.id }];
}

/**
 * Called when a look of a Workspace ends, done or failed: where the run is waiting on its looks and none is under way, it moves
 * on. Anything else it does nothing for, so a look the page asked for moves no run.
 */
export function afterALook(db: AccountDb, tenantId: string, workspaceId: string, connectors: ConnectorFacts, now: Date): DigestMessage[] {
  return db.transaction((tx) => {
    const run = openRunOf(tx, tenantId, workspaceId);
    if (!run || run.step !== 'look') return [];
    return settle(tx, run, connectors, now, false);
  });
}

/** The run, where it is open, at this step, and its digest is still on with a live Panel; ends it, stopped, where it is not. */
export function runStillGoing(tx: InATransaction, tenantId: string, workspaceId: string, runId: string, step: RunRow['step'] | readonly RunRow['step'][], now: Date): RunRow | null {
  const run = tx.select().from(digestRuns).where(and(eq(digestRuns.tenantId, tenantId), eq(digestRuns.id, runId))).get();
  if (!run || run.endedAt !== null || run.workspaceId !== workspaceId || !(typeof step === 'string' ? [step] : step).includes(run.step)) return null;
  const inside = tx as unknown as AccountDb;
  const row = digestRow(inside, tenantId, workspaceId);
  if (!getWorkspace(inside, tenantId, workspaceId) || !row || row.turnedOnAt === null || !panelIsLive(inside, tenantId, workspaceId, row.panelId)) {
    endRun(tx, run, { failure: STOPPED }, now);
    return null;
  }
  return run;
}

// --- the split --------------------------------------------------------------

/** What the Worker needs to read one email and split it: the connection, and which email. Never the email's words. */
export interface SplitAsk {
  sourceAccountId: string;
  connectorId: string;
  /** The email's id at the source. */
  ref: string;
  /** The newsletter's name and the email's subject, given to Claude. */
  name: string;
  subject: string;
}

/**
 * The email to split, or null where this delivery is not the one to take (the run ended, moved on or stopped; the email was split
 * already), or `skip` where it cannot be split now: its newsletter was taken off or its mailbox disconnected, and the run goes
 * on without it. Only an email stored for an added newsletter of this Workspace, taken up by this run, is ever read.
 */
export function splitAsk(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  runId: string,
  editionId: string,
  now: Date,
): { ask: SplitAsk } | 'skip' | null {
  return db.transaction((tx) => {
    const run = runStillGoing(tx, tenantId, workspaceId, runId, 'split', now);
    if (!run) return null;
    const edition = tx
      .select()
      .from(digestEditions)
      .where(and(eq(digestEditions.tenantId, tenantId), eq(digestEditions.workspaceId, workspaceId), eq(digestEditions.id, editionId), eq(digestEditions.runId, runId), isNull(digestEditions.splitAt)))
      .get();
    if (!edition) return null;
    const source = tx
      .select()
      .from(digestSources)
      .where(and(eq(digestSources.tenantId, tenantId), eq(digestSources.workspaceId, workspaceId), eq(digestSources.id, edition.sourceId), isNotNull(digestSources.addedAt)))
      .get();
    const connection = source
      ? tx
          .select({ id: connectorAccounts.id })
          .from(connectorAccounts)
          .where(
            and(
              eq(connectorAccounts.tenantId, tenantId),
              eq(connectorAccounts.workspaceId, workspaceId),
              eq(connectorAccounts.connectorId, source.connectorId),
              eq(connectorAccounts.externalAccountKey, source.externalAccountKey),
            ),
          )
          .get()
      : undefined;
    if (!source || !connection) return 'skip';
    return { ask: { sourceAccountId: connection.id, connectorId: source.connectorId, ref: edition.sourceRef, name: source.name, subject: edition.subject } };
  });
}

/** One story of an email, as the Worker worked it out: its id comes from the email and its place in it. */
export interface StoryToStore {
  id: string;
  title: string;
  summary: string;
  /** The article's address, or null where the story has none. */
  link: string | null;
  advertisement: boolean;
}

/** After an email was dealt with, whether the run's next step is now to be queued, and which. */
function afterAnEdition(tx: InATransaction, run: RunRow, now: Date): DigestMessage[] {
  if (toSplit(tx, run).length > 0) {
    tx.update(digestRuns).set({ leaseUntil: new Date(now.getTime() + LEASE).toISOString() }).where(eq(digestRuns.id, run.id)).run();
    return [];
  }
  const split = tx
    .select({ id: digestEditions.id })
    .from(digestEditions)
    .where(and(eq(digestEditions.tenantId, run.tenantId), eq(digestEditions.runId, run.id), isNotNull(digestEditions.splitAt)))
    .limit(1)
    .get();
  return afterTheSplits(tx, run, now, split ? null : NONE_READ);
}

/**
 * Stores what one email was split into, and that it was split, in one transaction. A split counts as finished when it is stored; the
 * call that stores the last returns the choice, and no other does. Stories already stored are left as they are, so a split delivered
 * twice writes nothing the second time.
 */
export function recordSplit(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  runId: string,
  editionId: string,
  stories: readonly StoryToStore[],
  now: Date,
): DigestMessage[] {
  return db.transaction((tx) => {
    const run = runStillGoing(tx, tenantId, workspaceId, runId, 'split', now);
    if (!run) return [];
    const edition = tx
      .select()
      .from(digestEditions)
      .where(and(eq(digestEditions.tenantId, tenantId), eq(digestEditions.id, editionId), eq(digestEditions.runId, runId), isNull(digestEditions.splitAt)))
      .get();
    if (!edition) return [];
    stories.forEach((story, position) => {
      tx.insert(digestStories)
        .values({
          id: story.id,
          tenantId,
          workspaceId,
          editionId,
          position,
          title: story.title,
          summary: story.summary,
          link: story.link,
          advertisement: story.advertisement,
          createdAt: now.toISOString(),
        })
        .onConflictDoNothing()
        .run();
    });
    tx.update(digestEditions).set({ splitAt: now.toISOString() }).where(eq(digestEditions.id, editionId)).run();
    return afterAnEdition(tx, run, now);
  });
}

/**
 * An email that could not be split is given up for the day, and for good after three mornings. `counts` is false where it was not
 * Claude's fault (its newsletter taken off, its mailbox gone), which costs it no morning.
 */
export function giveUpAnEdition(db: AccountDb, tenantId: string, workspaceId: string, runId: string, editionId: string, counts: boolean, now: Date): DigestMessage[] {
  return db.transaction((tx) => {
    const run = runStillGoing(tx, tenantId, workspaceId, runId, 'split', now);
    if (!run) return [];
    const edition = tx
      .select()
      .from(digestEditions)
      .where(and(eq(digestEditions.tenantId, tenantId), eq(digestEditions.id, editionId), eq(digestEditions.runId, runId), isNull(digestEditions.splitAt)))
      .get();
    if (!edition) return [];
    tx.update(digestEditions)
      .set({ runId: null, tries: counts ? edition.tries + 1 : edition.tries })
      .where(eq(digestEditions.id, editionId))
      .run();
    return afterAnEdition(tx, run, now);
  });
}

/** Ends the run the Worker cannot go on with, saying why in words for a person. */
export function failTheRun(db: AccountDb, tenantId: string, workspaceId: string, runId: string, why: string, now: Date): void {
  db.transaction((tx) => {
    const run = tx.select().from(digestRuns).where(and(eq(digestRuns.tenantId, tenantId), eq(digestRuns.id, runId))).get();
    if (!run || run.endedAt !== null || run.workspaceId !== workspaceId) return;
    endRun(tx, run, { failure: why }, now);
  });
}

// --- the choice -------------------------------------------------------------

/** One story as the choice shows it. */
export interface StoryShown {
  id: string;
  title: string;
  /** Null for a story of an earlier day, shown by its title alone. */
  summary: string | null;
  advertisement: boolean;
  /** The Item's article address, where the story has one. */
  link: string | null;
  /** The newsletter's or place's name, which the choice is told so that the same news from several sources counts in its favour. */
  source: string;
  /** The votes a post had, where its place counts them; null elsewhere. */
  votes: number | null;
}

export interface ChoiceAsk {
  wants: string;
  most: number;
  outside: number;
  categories: string[];
  /** Earlier days' stories first, then the new ones. */
  shown: StoryShown[];
  earlier: number;
  /** What the person's thumbs and moves say they like: at most the newest 60 of each, as titles ("Reading digest: a story does not show its article or newsletters…", issue 2447). */
  rated: Taste[];
}

/**
 * What the choice is shown: the words, both numbers, the categories, the titles of the 300 newest stories of the last 14 days
 * that were chosen on, and the newest 400 stories still waiting, which the older ones passed over at the end of the choice.
 * Null where this delivery is not the one to take.
 */
export function choiceAsk(db: AccountDb, tenantId: string, workspaceId: string, runId: string, now: Date): ChoiceAsk | null {
  return db.transaction((tx) => {
    const run = runStillGoing(tx, tenantId, workspaceId, runId, 'choose', now);
    if (!run) return null;
    const row = digestRow(tx as unknown as AccountDb, tenantId, workspaceId)!;
    // Every story waiting but those of a place taken off meanwhile, newest first; where more than 400 wait, the sources take turns.
    const waitingAll = tx
      .select({
        id: digestStories.id,
        title: digestStories.title,
        summary: digestStories.summary,
        advertisement: digestStories.advertisement,
        link: digestStories.link,
        receivedAt: digestEditions.receivedAt,
        position: digestStories.position,
        sourceId: digestEditions.sourceId,
        source: digestSources.name,
        votes: digestEditions.votes,
      })
      .from(digestStories)
      .innerJoin(digestEditions, eq(digestEditions.id, digestStories.editionId))
      .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
      .where(
        and(
          eq(digestStories.tenantId, tenantId),
          eq(digestStories.workspaceId, workspaceId),
          isNull(digestStories.chosenAt),
          sql`NOT (${digestSources.kind} = 'place' AND ${digestSources.addedAt} IS NULL)`,
        ),
      )
      .orderBy(desc(digestEditions.receivedAt), asc(digestStories.position), asc(digestStories.id))
      .all();
    const waiting = takeTurns(waitingAll, NEW_STORIES_MOST);
    const reach = new Date(now.getTime() - EARLIER_DAYS * DAY).toISOString();
    const earlier = tx
      .select({ id: digestStories.id, title: digestStories.title, advertisement: digestStories.advertisement, link: digestStories.link })
      .from(digestStories)
      .where(
        and(
          eq(digestStories.tenantId, tenantId),
          eq(digestStories.workspaceId, workspaceId),
          isNotNull(digestStories.chosenAt),
          gt(digestStories.createdAt, reach),
        ),
      )
      .orderBy(desc(digestStories.createdAt), desc(digestStories.id))
      .limit(EARLIER_STORIES_MOST)
      .all()
      .reverse();
    return {
      wants: row.wants,
      most: row.most,
      outside: row.outside,
      categories: categoriesOf(row.categories),
      shown: [
        ...earlier.map((one) => ({ id: one.id, title: one.title, summary: null, advertisement: one.advertisement, link: one.link, source: '', votes: null })),
        ...waiting.map((one) => ({ id: one.id, title: one.title, summary: one.summary, advertisement: one.advertisement, link: one.link, source: one.source, votes: one.votes })),
      ],
      earlier: earlier.length,
      rated: tasteForTheChoice(tx as unknown as AccountDb, tenantId, workspaceId),
    };
  });
}

/** What the choice settled for one new story. */
export interface StorySettledToStore {
  id: string;
  /** The first story it repeats, or null. */
  sameAsId: string | null;
  category: string | null;
  pick: 'fits' | 'outside' | 'no';
}

/** An Item to make of a picked story, its ids worked out from the story so a choice made again makes the same Item. */
export interface ItemToMake {
  storyId: string;
  itemId: string;
  commandId: string;
}

/**
 * Stores the choice, makes its Items and ends the run, in one transaction: each story's pick, repeat and category, each picked story
 * as an Item through `capture_item`, the stories older than the newest 400 as passed over, and the emails that are due to be marked
 * as read. **The Items are made in the reverse of the order answered, since each is filed at the top, so the first is on top.** None of
 * the jobs a capture starts is started, and the filing is not counted as a decision of the person's.
 *
 * Returns the markings to queue. Anything wrong with the answer throws and rolls all of it back, and the delivery after finds the run
 * either still at the choice or ended.
 */
export function recordChoice(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  runId: string,
  settled: readonly StorySettledToStore[],
  items: readonly ItemToMake[],
  now: Date,
): DigestMessage[] {
  return db.transaction((tx) => {
    const run = runStillGoing(tx, tenantId, workspaceId, runId, 'choose', now);
    if (!run) return [];
    const inside = tx as unknown as AccountDb;
    const row = digestRow(inside, tenantId, workspaceId)!;
    const stamp = now.toISOString();
    const waiting = tx
      .select({ id: digestStories.id })
      .from(digestStories)
      .where(and(eq(digestStories.tenantId, tenantId), eq(digestStories.workspaceId, workspaceId), isNull(digestStories.chosenAt)))
      .all()
      .map((one) => one.id);
    const waitingIds = new Set(waiting);
    const known = new Set([...waiting, ...settled.map((one) => one.id)]);
    for (const one of settled) {
      if (!waitingIds.has(one.id)) throw new Error('The choice names a story that is not waiting for one');
      if (one.sameAsId !== null && one.sameAsId !== one.id && !known.has(one.sameAsId) && !storyExists(tx, tenantId, workspaceId, one.sameAsId)) {
        throw new Error('The choice names a repeat of a story this Workspace does not have');
      }
    }
    // Every story not answered for was passed over, which includes the ones older than the newest 400.
    const answered = new Set(settled.map((one) => one.id));
    for (const some of chunks(waiting.filter((id) => !answered.has(id)))) {
      tx.update(digestStories).set({ pick: 'no', chosenAt: stamp }).where(inArray(digestStories.id, some)).run();
    }
    for (const one of settled) {
      tx.update(digestStories)
        .set({ pick: one.pick, category: one.category, chosenAt: stamp })
        .where(eq(digestStories.id, one.id))
        .run();
    }
    for (const one of settled) {
      if (one.sameAsId !== null && one.sameAsId !== one.id) {
        tx.update(digestStories).set({ sameAsId: one.sameAsId }).where(eq(digestStories.id, one.id)).run();
      }
    }
    // The Items, the first answered last.
    for (const item of [...items].reverse()) {
      const story = tx
        .select({
          title: digestStories.title,
          summary: digestStories.summary,
          link: digestStories.link,
          category: digestStories.category,
          editionLink: digestEditions.link,
          receivedAt: digestEditions.receivedAt,
          sender: digestSources.name,
        })
        .from(digestStories)
        .innerJoin(digestEditions, eq(digestEditions.id, digestStories.editionId))
        .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
        .where(and(eq(digestStories.tenantId, tenantId), eq(digestStories.id, item.storyId)))
        .get();
      if (!story || !answered.has(item.storyId)) throw new Error('The choice makes an Item of a story it did not pick');
      const title = itemTitleOf(story.title);
      const description = itemDescriptionOf(story.summary);
      const category = story.category !== null && itemCategorySchema.safeParse(story.category).success ? story.category : undefined;
      const address = webAddressOf(story.link) ?? webAddressOf(story.editionLink);
      runCommand(
        inside,
        tenantId,
        'capture_item',
        {
          commandId: item.commandId,
          issuedAt: stamp,
          workspaceId,
          itemId: item.itemId,
          // The summary is the description; a story with none is described by its title, since a capture holds words.
          message: description === '' ? title || 'Story' : description,
          title: title === '' ? 'Story' : title,
          titleKept: true,
          capturedFrom: {
            source: READING_DIGEST,
            sourceId: item.storyId,
            ...(address ? { sourceLink: address } : {}),
            ...(story.sender.trim() !== '' ? { sender: story.sender.trim().slice(0, TITLE_LENGTH) } : {}),
            sourceTimestamp: story.receivedAt,
          },
          panelIds: [row.panelId!],
          workspaceDecided: true,
          ...(category ? { category } : {}),
        },
        { fromTheSource: true },
      );
      // `left_at` is the Item's last-changed time as the digest leaves it: a thumb and its Undo move it with the Item, and anything else does not.
      const made = getItem(inside, tenantId, item.itemId);
      tx.update(digestStories)
        .set({ itemId: item.itemId, placedPanelId: row.panelId, leftAt: made?.updatedAt ?? stamp })
        .where(eq(digestStories.id, item.storyId))
        .run();
    }
    const newsletters = new Set(
      items.length === 0
        ? []
        : tx
            .select({ sourceId: digestEditions.sourceId })
            .from(digestStories)
            .innerJoin(digestEditions, eq(digestEditions.id, digestStories.editionId))
            .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
            .where(and(inArray(digestStories.id, items.map((one) => one.storyId)), eq(digestSources.kind, 'newsletter')))
            .all()
            .map((one) => one.sourceId),
    );
    const ended = endRun(tx, run, { failure: null, picked: items.length, newsletters: newsletters.size }, now);
    // After the run has ended, one job for each picked web story that is to have a summary of its article (issue 2453, decision 9).
    const summaries = storiesToSummarise(tx, tenantId, workspaceId, items.map((one) => one.storyId));
    return [...ended, ...summaries.map((storyId) => ({ kind: 'summarise-a-story' as const, workspaceId, storyId }))];
  });
}

function storyExists(tx: InATransaction, tenantId: string, workspaceId: string, id: string): boolean {
  return (
    tx
      .select({ id: digestStories.id })
      .from(digestStories)
      .where(and(eq(digestStories.tenantId, tenantId), eq(digestStories.workspaceId, workspaceId), eq(digestStories.id, id)))
      .get() !== undefined
  );
}

// --- marking as read --------------------------------------------------------

/** What the Worker asks a connector to mark: the emails due in one mailbox, by their id at the source. */
export interface MarkAsk {
  emails: { editionId: string; ref: string }[];
  /** More are due than this ask holds. */
  more: boolean;
}

/**
 * The emails of one connection that are due to be marked as read: split, of a newsletter that is still added, in a mailbox this
 * Workspace still has connected. Never any other mail. Null where there is none.
 */
export function markAsk(db: AccountDb, tenantId: string, workspaceId: string, sourceAccountId: string): MarkAsk | null {
  const connection = db
    .select({ connectorId: connectorAccounts.connectorId, externalAccountKey: connectorAccounts.externalAccountKey })
    .from(connectorAccounts)
    .where(and(eq(connectorAccounts.tenantId, tenantId), eq(connectorAccounts.workspaceId, workspaceId), eq(connectorAccounts.id, sourceAccountId)))
    .get();
  if (!connection || connection.externalAccountKey === null) return null;
  const due = db
    .select({ editionId: digestEditions.id, ref: digestEditions.sourceRef })
    .from(digestEditions)
    .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
    .where(
      and(
        eq(digestEditions.tenantId, tenantId),
        eq(digestEditions.workspaceId, workspaceId),
        eq(digestEditions.readState, 'due'),
        isNotNull(digestSources.addedAt),
        eq(digestSources.connectorId, connection.connectorId),
        eq(digestSources.externalAccountKey, connection.externalAccountKey),
      ),
    )
    .orderBy(asc(digestEditions.receivedAt), asc(digestEditions.id))
    .limit(MARKED_AT_ONCE + 1)
    .all();
  if (due.length === 0) return null;
  return { emails: due.slice(0, MARKED_AT_ONCE), more: due.length > MARKED_AT_ONCE };
}

/**
 * Notes what the mailbox did with each email: marked, or refused for good, so it is never asked again; one to be tried later stays
 * due. An email not due any more is left as it is, so a step delivered twice after it was noted changes nothing. Returns whether
 * another message is to follow: some were noted and more are due.
 */
export function recordMarked(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  sourceAccountId: string,
  outcomes: Readonly<Record<string, 'done' | 'later' | 'refused'>>,
  now: Date,
): boolean {
  return db.transaction((tx) => {
    let noted = 0;
    for (const [editionId, outcome] of Object.entries(outcomes)) {
      if (outcome === 'later') continue;
      const changed = tx
        .update(digestEditions)
        .set({ readState: outcome })
        .where(
          and(
            eq(digestEditions.tenantId, tenantId),
            eq(digestEditions.workspaceId, workspaceId),
            eq(digestEditions.id, editionId),
            eq(digestEditions.readState, 'due'),
          ),
        )
        .returning({ id: digestEditions.id })
        .all();
      noted += changed.length;
    }
    if (noted === 0) return false;
    logRun(tx, tenantId, workspaceId, { marked: noted }, now);
    return markAsk(tx as unknown as AccountDb, tenantId, workspaceId, sourceAccountId) !== null;
  });
}

/** The Workspaces of an account whose digest is on, by name, in the order they were made. */
export function workspacesWithADigestOn(db: AccountDb, tenantId: string): { workspaceId: string; name: string }[] {
  const on = new Set(
    db
      .select({ workspaceId: digests.workspaceId })
      .from(digests)
      .where(and(eq(digests.tenantId, tenantId), isNotNull(digests.turnedOnAt)))
      .all()
      .map((one) => one.workspaceId),
  );
  return listWorkspaces(db, tenantId)
    .filter((one) => on.has(one.id))
    .map((one) => ({ workspaceId: one.id, name: one.name }));
}

/** Whether a Workspace has a run open, for the tests and the operator's start. */
export function digestRunOpen(db: AccountDb, tenantId: string, workspaceId: string): boolean {
  return openRunOf(db, tenantId, workspaceId) !== undefined;
}

