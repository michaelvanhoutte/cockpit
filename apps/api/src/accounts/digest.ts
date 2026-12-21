import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { panelTakesItems, type CommandPayload } from '@cockpit/shared';
import {
  DIGEST_LOOK_DAYS,
  DIGEST_LOOK_EMAILS,
  DIGEST_SOURCES_SHOWN,
  type DigestLast,
  type DigestMailbox,
  type DigestPage,
  type DigestSource,
} from '@cockpit/shared/digest';
import type { DigestPanelChoiceCommand } from '@cockpit/shared/digest-commands';
import { panelNamed } from '../domain/panels.js';
import { nextDigestStart } from '../domain/digest-time.js';
import type { AccountDb } from './client.js';
import {
  dashboardTheChangeIsAbout,
  panelTheChangeIsAbout,
  runCommand,
  WorkspaceNotFoundError,
} from './command-service.js';
import { getPanel, getSourceAccount, getWorkspace, listDashboards, listPanels, panelNamesTaken } from './repo.js';
import { rateStory } from './digest-stories.js';
import { addedPlacesOf, mayPutBack, placesOnTheList, PLACES_FULL } from './digest-places.js';
import { commands, connectorAccounts, digestEditions, digestMailboxes, digestRuns, digests, digestSources, digestStories } from './schema.js';

/**
 * The reading digest's page, its settings and its look through the mailboxes ("Reading digest: there is nowhere to say what
 * to read…", issue 2445). Stored in `digests`, `digest_mailboxes`, `digest_sources` and `digest_editions` (`schema.ts`).
 *
 * **Nothing here names a connector.** What a connector is called and whether it reads newsletters come in as `connectors`,
 * from each manifest, so the store never asks which one it is looking at.
 *
 * **Names and subjects never leave the store but in the page's own answer**: the command log, the announcement and every
 * server log say how many were found, and never which.
 */

type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];
type CommandRow = typeof commands.$inferInsert;

/** What the store is told of each connector, from its manifest: its name on screen, and whether it reads newsletters. */
export type ConnectorFacts = Readonly<Record<string, { name: string; reads: boolean }>>;

/** A change the digest refuses, in words for the person: a 400. */
export class DigestRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DigestRefusedError';
  }
}

/** A digest or a newsletter this Workspace does not have: a 404, which another Workspace's is too. */
export class DigestNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DigestNotFoundError';
  }
}

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** A look nothing has stepped for this long is dead, and another may start. */
const LOOK_STALE = 15 * 60_000;
/** A look this recent is not made again by opening the page. */
const LOOK_AGAIN = HOUR;
/** A failed look is tried again by opening the page after this. */
const RETRY_AFTER_FAILURE = 60_000;
/** A look starts this far before where the last one ended, so what arrived while it ran is not missed. */
const OVERLAP = HOUR;

const COMMANDS = ['turn_on_digest', 'set_digest_settings', 'turn_off_digest', 'set_newsletter_read', 'rate_story'] as const;
type DigestCommandName = (typeof COMMANDS)[number];

export function isDigestCommand(name: string): name is DigestCommandName {
  return (COMMANDS as readonly string[]).includes(name);
}

/** Said in the log of a digest command: what changed, never the words or the names. */
export function digestForTheLog(payload: object): object {
  const { wants: _wants, categories: _categories, ...rest } = payload as Record<string, unknown>;
  const panel = rest['panel'] as { dashboardName?: string } | undefined;
  if (panel && 'dashboardName' in panel) {
    const { dashboardName: _name, ...kept } = panel;
    return { ...rest, panel: kept };
  }
  return rest;
}

// --- the page ---------------------------------------------------------------

export interface Connection {
  id: string;
  connectorId: string;
  externalAccountKey: string;
  displayName: string;
}

/** The connections of the Workspace whose connector reads newsletters, oldest first. */
export function readingConnections(db: AccountDb, tenantId: string, workspaceId: string, connectors: ConnectorFacts): Connection[] {
  return db
    .select({
      id: connectorAccounts.id,
      connectorId: connectorAccounts.connectorId,
      externalAccountKey: connectorAccounts.externalAccountKey,
      displayName: connectorAccounts.displayName,
    })
    .from(connectorAccounts)
    .where(and(eq(connectorAccounts.tenantId, tenantId), eq(connectorAccounts.workspaceId, workspaceId)))
    .orderBy(asc(connectorAccounts.connectedAt), asc(connectorAccounts.id))
    .all()
    .filter((one) => connectors[one.connectorId]?.reads === true);
}

export interface Cursor {
  lookId: string;
  from: string;
  until: string;
  page: string | null;
  seen: number;
  found: number;
  at: string;
}

export function cursorOf(stored: string | null): Cursor | null {
  if (stored === null) return null;
  try {
    const parsed = JSON.parse(stored) as Partial<Cursor> | null;
    if (parsed && typeof parsed.lookId === 'string' && typeof parsed.from === 'string' && typeof parsed.until === 'string' && typeof parsed.at === 'string') {
      return {
        lookId: parsed.lookId,
        from: parsed.from,
        until: parsed.until,
        page: typeof parsed.page === 'string' ? parsed.page : null,
        seen: typeof parsed.seen === 'number' ? parsed.seen : 0,
        found: typeof parsed.found === 'number' ? parsed.found : 0,
        at: parsed.at,
      };
    }
  } catch {
    // A cursor this release cannot read is no look under way.
  }
  return null;
}

/** A look under way that something stepped lately. */
export function underWay(cursor: Cursor | null, now: Date): cursor is Cursor {
  return cursor !== null && now.getTime() - Date.parse(cursor.at) < LOOK_STALE;
}

export function categoriesOf(stored: string): string[] {
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter((one): one is string => typeof one === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * What *Settings › Reading digest* draws for one Workspace: the digest as it is, the Panels it can fill, the mailboxes that
 * read newsletters and how their last look went, and the newest newsletters found in them. Newsletters of a connection that
 * is gone are kept and not listed. A digest whose Panel is gone, or with no mailbox left, is paused.
 */
export function digestPage(db: AccountDb, tenantId: string, workspaceId: string, connectors: ConnectorFacts, now: Date): Omit<DigestPage, 'canRead'> {
  if (!getWorkspace(db, tenantId, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
  const row = db
    .select()
    .from(digests)
    .where(and(eq(digests.tenantId, tenantId), eq(digests.workspaceId, workspaceId)))
    .get();
  const connections = readingConnections(db, tenantId, workspaceId, connectors);

  const dashboardsOf = listDashboards(db, tenantId, workspaceId);
  const panelChoices = dashboardsOf.flatMap((dashboard) =>
    listPanels(db, tenantId, dashboard.id)
      .filter((panel) => panelTakesItems(panel))
      .map((panel) => ({ panelId: panel.id, dashboardId: dashboard.id, label: `${dashboard.name} › ${panel.name}` })),
  );

  const looked = new Map(
    db
      .select()
      .from(digestMailboxes)
      .where(and(eq(digestMailboxes.tenantId, tenantId), eq(digestMailboxes.workspaceId, workspaceId)))
      .all()
      .map((one) => [`${one.connectorId}\0${one.externalAccountKey}`, one] as const),
  );
  const mailboxes: DigestMailbox[] = connections.map((one) => {
    const kept = looked.get(`${one.connectorId}\0${one.externalAccountKey}`);
    return {
      connectorId: one.connectorId,
      externalAccountKey: one.externalAccountKey,
      connectorName: connectors[one.connectorId]!.name,
      account: one.displayName,
      looking: underWay(cursorOf(kept?.cursor ?? null), now),
      failure: kept?.failure ?? null,
    };
  });

  const sources: DigestSource[] = [];
  if (connections.length > 0) {
    const accountOf = new Map(connections.map((one) => [`${one.connectorId}\0${one.externalAccountKey}`, one.displayName]));
    const found = db
      .select()
      .from(digestSources)
      .where(
        and(
          eq(digestSources.tenantId, tenantId),
          eq(digestSources.workspaceId, workspaceId),
          eq(digestSources.kind, 'newsletter'),
          inArray(digestSources.connectorId, [...new Set(connections.map((one) => one.connectorId))]),
        ),
      )
      .orderBy(desc(digestSources.latestAt), asc(digestSources.name), asc(digestSources.id))
      .all();
    for (const one of found) {
      const account = accountOf.get(`${one.connectorId}\0${one.externalAccountKey}`);
      if (account === undefined) continue;
      sources.push({
        id: one.id,
        name: one.name,
        address: one.address,
        account,
        latestSubject: one.latestSubject,
        latestAt: one.latestAt,
        added: one.addedAt !== null,
      });
      if (sources.length === DIGEST_SOURCES_SHOWN) break;
    }
  }

  const places = placesOnTheList(db, tenantId, workspaceId);
  const on = row?.turnedOnAt != null;
  const panelThere = row?.panelId != null && panelChoices.some((one) => one.panelId === row.panelId);
  return {
    digest: row
      ? {
          wants: row.wants,
          most: row.most,
          outside: row.outside,
          categories: categoriesOf(row.categories),
          panelId: row.panelId,
          timeZone: row.timeZone,
          on,
          paused: !on ? null : !panelThere ? 'panel-deleted' : connections.length === 0 && places.length === 0 ? 'no-mailbox' : null,
          last: on ? lastDigest(db, tenantId, workspaceId, mailboxes.filter((one) => one.failure !== null).length) : null,
        }
      : null,
    panels: panelChoices,
    dashboards: dashboardsOf.map((one) => ({ dashboardId: one.id, name: one.name })),
    mailboxes,
    sources,
    places,
    hasConnection: connections.length > 0,
  };
}

/**
 * How the last digest went, for the line under *On*: the one under way, else the last that ended, a morning stopped by turning
 * the digest off or losing its Panel counted for none. `first` is true while no digest has been made yet.
 */
function lastDigest(db: AccountDb, tenantId: string, workspaceId: string, missed: number): DigestLast | null {
  const mine = and(eq(digestRuns.tenantId, tenantId), eq(digestRuns.workspaceId, workspaceId), or(isNull(digestRuns.failure), ne(digestRuns.failure, STOPPED)));
  const newest = (...more: SQL[]) =>
    db.select().from(digestRuns).where(and(mine, ...more)).orderBy(desc(digestRuns.startedAt), desc(digestRuns.id)).limit(1).get();
  const open = newest(isNull(digestRuns.endedAt));
  if (open) {
    const made = db.select({ id: digestRuns.id }).from(digestRuns).where(and(mine, isNotNull(digestRuns.endedAt), isNull(digestRuns.failure))).limit(1).get();
    return { state: 'making', first: made === undefined, at: open.startedAt, stories: 0, places: 0, newsletters: 0, failure: null, missed };
  }
  const ended = newest();
  if (!ended) return null;
  return {
    state: ended.failure === null ? 'made' : 'failed',
    first: false,
    at: ended.endedAt,
    stories: ended.picked,
    places: ended.failure === null ? placesPickedBy(db, tenantId, workspaceId, ended) : 0,
    newsletters: ended.newsletters,
    failure: ended.failure,
    missed,
  };
}

/**
 * From how many places the stories of a run came: the places whose stories it picked, which it chose at the moment it ended. Stories
 * are looked for from 8 days before the run began, which is as far back as any of them was made.
 */
function placesPickedBy(db: AccountDb, tenantId: string, workspaceId: string, run: typeof digestRuns.$inferSelect): number {
  if (run.endedAt === null || run.picked === 0) return 0;
  const since = new Date(Date.parse(run.startedAt) - 8 * DAY).toISOString();
  return db
    .selectDistinct({ sourceId: digestEditions.sourceId })
    .from(digestStories)
    .innerJoin(digestEditions, eq(digestEditions.id, digestStories.editionId))
    .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
    .where(
      and(
        eq(digestStories.tenantId, tenantId),
        eq(digestStories.workspaceId, workspaceId),
        gte(digestStories.createdAt, since),
        eq(digestStories.chosenAt, run.endedAt),
        isNotNull(digestStories.itemId),
        eq(digestSources.kind, 'place'),
      ),
    )
    .all().length;
}

/** What a run that was stopped, by the digest turned off or its Panel or Workspace gone, says in place of a reason. No page shows it. */
export const STOPPED = 'stopped';

// --- the commands -----------------------------------------------------------

/**
 * The digest's commands, in the Workspace the envelope names. Every refusal is raised before anything is written or inside the one
 * transaction that writes it, so a refused change leaves nothing behind. A Panel or Dashboard it makes is made by the same
 * commands a person's own are (`add_panel`, `add_dashboard`, `set_panel_settings`), inside that transaction.
 */
export function runDigestCommand(
  db: AccountDb,
  tenantId: string,
  name: DigestCommandName,
  payload: CommandPayload<DigestCommandName>,
  commandRow: CommandRow,
): boolean {
  if (!getWorkspace(db, tenantId, payload.workspaceId)) throw new WorkspaceNotFoundError(payload.workspaceId);
  const at = commandRow.receivedAt;
  switch (name) {
    case 'turn_on_digest': {
      const cmd = payload as CommandPayload<'turn_on_digest'>;
      return db.transaction((tx) => {
        const database = tx as unknown as AccountDb;
        const wants = cmd.wants.trim();
        if (wants === '') throw new DigestRefusedError('Say what you want to read first');
        if (cmd.outside > cmd.most) throw new DigestRefusedError('The stories a little outside what you wrote can’t be more than all of them');
        if (!validTimeZone(cmd.timeZone)) throw new DigestRefusedError('That time zone is not one Cockpit knows');
        if (addedSourcesOf(database, tenantId, cmd.workspaceId) === 0 && addedPlacesOf(database, tenantId, cmd.workspaceId) === 0) throw new DigestRefusedError('Add a place or a newsletter first');
        const panelId = resolvePanel(database, tenantId, cmd.workspaceId, cmd.panel, cmd.issuedAt);
        const held = digestRow(database, tenantId, cmd.workspaceId);
        const values = { panelId, wants, most: cmd.most, outside: cmd.outside, categories: JSON.stringify(cmd.categories), timeZone: cmd.timeZone };
        if (held) {
          // Turned on again, or the zone changed while it is on: the first digest is made at once, and the next start follows the zone.
          const nextAt = held.turnedOnAt === null ? at : held.timeZone !== cmd.timeZone ? nextDigestStart(new Date(at), cmd.timeZone).toISOString() : held.nextAt;
          tx.update(digests)
            .set({ ...values, turnedOnAt: held.turnedOnAt ?? at, nextAt, updatedAt: at })
            .where(and(eq(digests.tenantId, tenantId), eq(digests.id, held.id)))
            .run();
        } else {
          tx.insert(digests)
            .values({ id: crypto.randomUUID(), tenantId, workspaceId: cmd.workspaceId, ...values, turnedOnAt: at, nextAt: at, createdAt: at, updatedAt: at })
            .run();
        }
        tx.insert(commands).values(commandRow).run();
        return true;
      });
    }
    case 'set_digest_settings': {
      const cmd = payload as CommandPayload<'set_digest_settings'>;
      return db.transaction((tx) => {
        const database = tx as unknown as AccountDb;
        const held = digestRow(database, tenantId, cmd.workspaceId);
        if (!held) throw new DigestNotFoundError('This Workspace has no reading digest yet');
        const set: Partial<typeof digests.$inferInsert> = {};
        if (cmd.wants !== undefined) {
          set.wants = cmd.wants.trim();
          if (set.wants === '') throw new DigestRefusedError('Say what you want to read first');
        }
        if (cmd.categories !== undefined) set.categories = JSON.stringify(cmd.categories);
        if (cmd.timeZone !== undefined) {
          if (!validTimeZone(cmd.timeZone)) throw new DigestRefusedError('That time zone is not one Cockpit knows');
          set.timeZone = cmd.timeZone;
          // A start waiting follows the zone; one already due is left, for the timer to take.
          if (held.turnedOnAt !== null && held.timeZone !== cmd.timeZone && (held.nextAt === null || held.nextAt > at)) {
            set.nextAt = nextDigestStart(new Date(at), cmd.timeZone).toISOString();
          }
        }
        // The second number is never above the first: lowering the first lowers both, and raising the second past it is refused.
        const most = cmd.most ?? held.most;
        let outside = cmd.outside ?? held.outside;
        if (cmd.outside !== undefined && cmd.outside > most) {
          throw new DigestRefusedError('The stories a little outside what you wrote can’t be more than all of them');
        }
        if (outside > most) outside = most;
        if (cmd.most !== undefined) set.most = cmd.most;
        if (cmd.most !== undefined || cmd.outside !== undefined) set.outside = outside;
        if (cmd.panel !== undefined) set.panelId = resolvePanel(database, tenantId, cmd.workspaceId, cmd.panel, cmd.issuedAt);
        tx.update(digests)
          .set({ ...set, updatedAt: at })
          .where(and(eq(digests.tenantId, tenantId), eq(digests.id, held.id)))
          .run();
        tx.insert(commands).values(commandRow).run();
        return true;
      });
    }
    case 'turn_off_digest': {
      const cmd = payload as CommandPayload<'turn_off_digest'>;
      return db.transaction((tx) => {
        const held = digestRow(tx as unknown as AccountDb, tenantId, cmd.workspaceId);
        if (!held) throw new DigestNotFoundError('This Workspace has no reading digest yet');
        tx.update(digests)
          .set({ turnedOnAt: null, nextAt: null, updatedAt: at })
          .where(and(eq(digests.tenantId, tenantId), eq(digests.id, held.id)))
          .run();
        tx.insert(commands).values(commandRow).run();
        return true;
      });
    }
    case 'set_newsletter_read': {
      const cmd = payload as CommandPayload<'set_newsletter_read'>;
      return db.transaction((tx) => {
        const source = tx
          .select({ id: digestSources.id, addedAt: digestSources.addedAt, kind: digestSources.kind })
          .from(digestSources)
          .where(and(eq(digestSources.tenantId, tenantId), eq(digestSources.workspaceId, cmd.workspaceId), eq(digestSources.id, cmd.sourceId)))
          .get();
        if (!source) throw new DigestNotFoundError('That newsletter is not in this Workspace');
        // A place put back on the list by the command that sets whether a source is read is held to the 30 as an added one is.
        if (cmd.read && !mayPutBack(tx, tenantId, cmd.workspaceId, source)) throw new DigestRefusedError(PLACES_FULL);
        tx.update(digestSources)
          .set({ addedAt: cmd.read ? (source.addedAt ?? at) : null })
          .where(and(eq(digestSources.tenantId, tenantId), eq(digestSources.id, source.id)))
          .run();
        tx.insert(commands).values(commandRow).run();
        return true;
      });
    }
    case 'rate_story':
      // A thumb, and with a down its dismissal (issue 2447).
      return rateStory(db, tenantId, payload as CommandPayload<'rate_story'>, commandRow);
  }
}

export function digestRow(db: AccountDb, tenantId: string, workspaceId: string) {
  return db
    .select()
    .from(digests)
    .where(and(eq(digests.tenantId, tenantId), eq(digests.workspaceId, workspaceId)))
    .get();
}

function validTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The newsletters added to what is read, in mailboxes this Workspace still has connected. */
export function addedSourcesOf(db: AccountDb, tenantId: string, workspaceId: string): number {
  return db
    .select({ id: digestSources.id })
    .from(digestSources)
    .innerJoin(
      connectorAccounts,
      and(
        eq(connectorAccounts.tenantId, digestSources.tenantId),
        eq(connectorAccounts.workspaceId, digestSources.workspaceId),
        eq(connectorAccounts.connectorId, digestSources.connectorId),
        eq(connectorAccounts.externalAccountKey, digestSources.externalAccountKey),
      ),
    )
    .where(and(eq(digestSources.tenantId, tenantId), eq(digestSources.workspaceId, workspaceId), isNotNull(digestSources.addedAt)))
    .all().length;
}

/** The name a new Panel takes: *Digest*, or *Digest 2* and on where that is taken on the Dashboard. */
function freeName(taken: readonly { id: string; name: string }[]): string {
  for (let number = 1; ; number += 1) {
    const name = number === 1 ? 'Digest' : `Digest ${number}`;
    if (!panelNamed(taken, name)) return name;
  }
}

/**
 * The Panel the stories go on, made where the choice says to. A Panel made earlier by the same choice (its id sent again under
 * a new command id) is the one used, so a digest sent twice is one digest and one Panel.
 */
function resolvePanel(db: AccountDb, tenantId: string, workspaceId: string, choice: DigestPanelChoiceCommand, at: string): string {
  const envelope = { issuedAt: at, workspaceId };
  if (choice.kind === 'existing') {
    const panel = panelTheChangeIsAbout(db, tenantId, workspaceId, choice.panelId);
    if (!panelTakesItems(panel)) throw new DigestRefusedError(`${panel.name} is not a Panel of Items`);
    return panel.id;
  }
  if (getPanel(db, tenantId, choice.panelId)) {
    const made = panelTheChangeIsAbout(db, tenantId, workspaceId, choice.panelId);
    if (!panelTakesItems(made)) throw new DigestRefusedError(`${made.name} is not a Panel of Items`);
    return made.id;
  }
  if (choice.kind === 'new') {
    const dashboard = dashboardTheChangeIsAbout(db, tenantId, workspaceId, choice.dashboardId);
    runCommand(db, tenantId, 'add_panel', {
      ...envelope,
      commandId: crypto.randomUUID(),
      dashboardId: dashboard.id,
      panelId: choice.panelId,
      name: freeName(panelNamesTaken(db, tenantId, dashboard.id)),
      kind: 'items',
    });
  } else {
    // The Dashboard comes with a Panel of its own, which is the one used.
    runCommand(db, tenantId, 'add_dashboard', {
      ...envelope,
      commandId: crypto.randomUUID(),
      dashboardId: choice.dashboardId,
      panelId: choice.panelId,
      name: choice.dashboardName,
    });
    runCommand(db, tenantId, 'set_panel_settings', { ...envelope, commandId: crypto.randomUUID(), panelId: choice.panelId, name: 'Digest' });
  }
  // Grouped by the day its Items came in, and never offered Items from the Inbox: the digest is all that goes there.
  runCommand(db, tenantId, 'set_panel_settings', { ...envelope, commandId: crypto.randomUUID(), panelId: choice.panelId, groupedBy: 'date', neverPropose: true });
  return choice.panelId;
}

/** A Workspace deleted turns its digest off and keeps it, as it keeps everything else it held. */
export function turnDigestOffWithWorkspace(tx: InATransaction, tenantId: string, workspaceId: string, at: string): void {
  tx.update(digests)
    .set({ turnedOnAt: null, nextAt: null, updatedAt: at })
    .where(and(eq(digests.tenantId, tenantId), eq(digests.workspaceId, workspaceId), isNotNull(digests.turnedOnAt)))
    .run();
}

// --- looking through the mailboxes ------------------------------------------

/** A look started: which connection, and the id every step of it carries. */
export interface LookStarted {
  sourceAccountId: string;
  lookId: string;
}

/**
 * Starts a look through each mailbox of the Workspace that reads newsletters and is not being looked through, unless the last
 * one finished less than an hour ago. The first look reaches back 30 days; the next starts an hour before where the last one
 * ended, and not before 30 days ago. A mailbox that failed is looked through again after a minute, from where the last
 * finished.
 */
export function startLooks(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  connectors: ConnectorFacts,
  now: Date,
  // A morning's digest looks through every mailbox that is not being looked through, however lately it was.
  { again = false }: { again?: boolean } = {},
): LookStarted[] {
  if (!getWorkspace(db, tenantId, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
  const started: LookStarted[] = [];
  const reach = now.getTime() - DIGEST_LOOK_DAYS * DAY;
  db.transaction((tx) => {
    for (const one of readingConnections(tx as unknown as AccountDb, tenantId, workspaceId, connectors)) {
      const kept = tx
        .select()
        .from(digestMailboxes)
        .where(
          and(
            eq(digestMailboxes.workspaceId, workspaceId),
            eq(digestMailboxes.connectorId, one.connectorId),
            eq(digestMailboxes.externalAccountKey, one.externalAccountKey),
          ),
        )
        .get();
      if (underWay(cursorOf(kept?.cursor ?? null), now)) continue;
      if (!again && kept?.lookedAt != null) {
        const since = now.getTime() - Date.parse(kept.lookedAt);
        if (since < (kept.failure === null ? LOOK_AGAIN : RETRY_AFTER_FAILURE)) continue;
      }
      const from = kept?.lookedUntil != null ? Math.max(Date.parse(kept.lookedUntil) - OVERLAP, reach) : reach;
      const cursor: Cursor = {
        lookId: crypto.randomUUID(),
        from: new Date(from).toISOString(),
        until: now.toISOString(),
        page: null,
        seen: 0,
        found: 0,
        at: now.toISOString(),
      };
      tx.insert(digestMailboxes)
        .values({ tenantId, workspaceId, connectorId: one.connectorId, externalAccountKey: one.externalAccountKey, cursor: JSON.stringify(cursor) })
        .onConflictDoUpdate({
          target: [digestMailboxes.workspaceId, digestMailboxes.connectorId, digestMailboxes.externalAccountKey],
          set: { cursor: JSON.stringify(cursor) },
        })
        .run();
      started.push({ sourceAccountId: one.id, lookId: cursor.lookId });
    }
    if (started.length > 0) logLook(tx, tenantId, workspaceId, { started: started.length }, now);
  });
  return started;
}

/** What a step asks the connector: the period, and where in it. Null where this step is not the one to take: the look was replaced, ended, or its connection is gone. */
export function lookStepAsk(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  sourceAccountId: string,
  lookId: string,
  page: string | null,
): { from: string; until: string } | null {
  const connection = getSourceAccount(db, tenantId, sourceAccountId);
  if (!connection || connection.workspaceId !== workspaceId || connection.externalAccountKey === null) return null;
  const kept = mailboxOf(db, workspaceId, connection.connectorId, connection.externalAccountKey);
  const cursor = cursorOf(kept?.cursor ?? null);
  if (!cursor || cursor.lookId !== lookId || cursor.page !== page) return null;
  return { from: cursor.from, until: cursor.until };
}

function mailboxOf(db: AccountDb | InATransaction, workspaceId: string, connectorId: string, externalAccountKey: string) {
  return db
    .select()
    .from(digestMailboxes)
    .where(
      and(
        eq(digestMailboxes.workspaceId, workspaceId),
        eq(digestMailboxes.connectorId, connectorId),
        eq(digestMailboxes.externalAccountKey, externalAccountKey),
      ),
    )
    .get();
}

/** One email a step found, with the ids it is stored under, which the job derives so that finding it twice is one row. */
export interface FoundNewsletterEmail {
  sourceId: string;
  editionId: string;
  ref: string;
  /** The sender's address, trimmed and lower case. */
  address: string;
  name: string;
  subject: string;
  at: string;
  link: string;
}

export interface LookStep {
  looked: number;
  next: string | null;
  emails: FoundNewsletterEmail[];
}

/**
 * Writes what one step found, in one transaction, and moves the look on: to the page the connector named, or to its end.
 * Newsletters and emails are written where they are not yet, and a newsletter's latest subject only where this email is
 * newer, so a step delivered twice writes the same rows. Nothing is written where the look was replaced or ended, or where the
 * connection has gone meanwhile. A look ends at the last page, or a first look after 1,000 emails looked at; it then forgets the emails
 * older than 30 days that were never split.
 *
 * Returns the page the next step asks for, or null where there is none.
 */
export function recordLookStep(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  sourceAccountId: string,
  lookId: string,
  page: string | null,
  step: LookStep,
  now: Date,
): { next: string | null } {
  return db.transaction((tx) => {
    const connection = getSourceAccount(db, tenantId, sourceAccountId);
    if (!connection || connection.workspaceId !== workspaceId || connection.externalAccountKey === null) {
      return { next: null };
    }
    const kept = mailboxOf(tx, workspaceId, connection.connectorId, connection.externalAccountKey);
    const cursor = cursorOf(kept?.cursor ?? null);
    if (!kept || !cursor || cursor.lookId !== lookId || cursor.page !== page) return { next: null };

    const stamp = now.toISOString();
    for (const email of step.emails) {
      tx.insert(digestSources)
        .values({
          id: email.sourceId,
          tenantId,
          workspaceId,
          kind: 'newsletter',
          connectorId: connection.connectorId,
          externalAccountKey: connection.externalAccountKey,
          address: email.address,
          name: email.name,
          addedAt: null,
          latestSubject: email.subject,
          latestAt: email.at,
          createdAt: stamp,
        })
        .onConflictDoUpdate({
          target: [digestSources.workspaceId, digestSources.connectorId, digestSources.externalAccountKey, digestSources.address, digestSources.name],
          set: { latestSubject: email.subject, latestAt: email.at },
          setWhere: sql`${digestSources.latestAt} IS NULL OR excluded.latest_at > ${digestSources.latestAt}`,
        })
        .run();
      tx.insert(digestEditions)
        .values({
          id: email.editionId,
          tenantId,
          workspaceId,
          sourceId: email.sourceId,
          sourceRef: email.ref,
          subject: email.subject,
          receivedAt: email.at,
          link: email.link,
          createdAt: stamp,
        })
        .onConflictDoNothing({ target: digestEditions.id })
        .run();
    }

    const seen = cursor.seen + step.looked;
    const found = cursor.found + step.emails.length;
    // The first look stops after 1,000 emails; a later one only covers what came in since, so it runs to its end.
    const firstLook = kept.lookedUntil === null;
    const goesOn = step.next !== null && (!firstLook || seen < DIGEST_LOOK_EMAILS);
    if (goesOn) {
      const moved: Cursor = { ...cursor, page: step.next, seen, found, at: stamp };
      tx.update(digestMailboxes)
        .set({ cursor: JSON.stringify(moved) })
        .where(
          and(
            eq(digestMailboxes.workspaceId, workspaceId),
            eq(digestMailboxes.connectorId, connection.connectorId),
            eq(digestMailboxes.externalAccountKey, connection.externalAccountKey),
          ),
        )
        .run();
    } else {
      tx.update(digestMailboxes)
        .set({
          cursor: null,
          failure: null,
          lookedFrom: kept.lookedFrom !== null && kept.lookedFrom < cursor.from ? kept.lookedFrom : cursor.from,
          lookedUntil: cursor.until,
          lookedAt: stamp,
        })
        .where(
          and(
            eq(digestMailboxes.workspaceId, workspaceId),
            eq(digestMailboxes.connectorId, connection.connectorId),
            eq(digestMailboxes.externalAccountKey, connection.externalAccountKey),
          ),
        )
        .run();
      // An email nobody split is not kept past the days a look reaches back.
      tx.delete(digestEditions)
        .where(
          and(
            eq(digestEditions.tenantId, tenantId),
            eq(digestEditions.workspaceId, workspaceId),
            isNull(digestEditions.splitAt),
            lt(digestEditions.receivedAt, new Date(now.getTime() - DIGEST_LOOK_DAYS * DAY).toISOString()),
          ),
        )
        .run();
    }
    logLook(tx, tenantId, workspaceId, { found: step.emails.length, done: !goesOn }, now);
    return { next: goesOn ? step.next : null };
  });
}

/**
 * Ends a look that failed, keeping why in words for a person. The period it was looking through is not marked as looked
 * through, so the next look starts from where the last finished.
 */
export function recordLookFailure(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  sourceAccountId: string,
  lookId: string,
  why: string,
  now: Date,
): void {
  db.transaction((tx) => {
    const connection = getSourceAccount(db, tenantId, sourceAccountId);
    if (!connection || connection.workspaceId !== workspaceId || connection.externalAccountKey === null) return;
    const kept = mailboxOf(tx, workspaceId, connection.connectorId, connection.externalAccountKey);
    const cursor = cursorOf(kept?.cursor ?? null);
    if (!kept || !cursor || cursor.lookId !== lookId) return;
    tx.update(digestMailboxes)
      .set({ cursor: null, failure: why, lookedAt: now.toISOString() })
      .where(
        and(
          eq(digestMailboxes.workspaceId, workspaceId),
          eq(digestMailboxes.connectorId, connection.connectorId),
          eq(digestMailboxes.externalAccountKey, connection.externalAccountKey),
        ),
      )
      .run();
    logLook(tx, tenantId, workspaceId, { failed: true }, now);
  });
}

/** What a look did, as the command log says it: counts only, so the page of a tab that is open reads it. Never a name or a subject. */
function logLook(tx: InATransaction, tenantId: string, workspaceId: string, said: Record<string, number | boolean>, now: Date): void {
  const at = now.toISOString();
  tx.insert(commands)
    .values({
      commandId: crypto.randomUUID(),
      tenantId,
      workspaceId,
      name: 'look_for_newsletters',
      payload: JSON.stringify(said),
      issuedAt: at,
      receivedAt: at,
    })
    .run();
}
