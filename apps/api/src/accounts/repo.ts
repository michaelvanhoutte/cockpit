import { alias } from 'drizzle-orm/sqlite-core';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, max, ne, notExists, or, sql } from 'drizzle-orm';
import type { Column, SQLWrapper } from 'drizzle-orm';
import { z } from 'zod';
import { swatchSchema } from '@cockpit/shared/board';
import {
  DEFAULT_ITEM_FORM_PRESENTATION,
  FOLLOW_UP_DAYS,
  REPLY_DAYS,
  NO_CONDITIONS,
  REWRITE_HISTORY_LIMIT,
  panelFilterFrom,
  panelColumnsSchema,
  panelViewSchema,
  panelNewSectionsAtSchema,
  panelGathers,
  panelTakesItems,
  showsCategories,
  panelCategoriesAndSortFrom,
  themeOf,
  type Addition,
  type AgentRun,
  type ClaudeStart,
  type Association,
  type Attachment,
  type Conversation,
  type Dashboard,
  type Filing,
  type Item,
  type ItemFormPresentation,
  type Layout,
  type LayoutRow,
  type MostUsedPanel,
  type Panel,
  type PossibleDuplicate,
  type RecurringItem,
  type Series,
  prioritySchema,
  refinementScopeSchema,
  type RewriteAttemptStatus,
  type SuggestedPanel,
  type Source,
  type SourceAccount,
  type StoredPanelKind,
  type Workspace,
} from '@cockpit/shared';
import type { AccountDb } from './client.js';
import { statusBeforeDraftIn } from '../domain/conversations.js';
import type { AttachmentForDownload, AttachmentRow } from '../domain/attachments.js';
import type { LayoutRowRow, PlacementRow } from '../domain/panels.js';
import type { MasterRow, SeriesRow } from '../domain/series.js';
import type { FilingChoice, FilingKind } from '../domain/filing-decisions.js';
import type { DecisionHistoryEntry } from '../domain/decision-history.js';
import {
  CATEGORIES_LISTED_PER_PANEL,
  NOTES_COMPARED,
  NOTES_SHOWN_PER_PANEL,
  OPEN_ITEMS_READ,
  SIMILAR_NOTES_SHOWN,
  lookupRanking,
  mostAlike,
  nearestOpenItems,
  type LookupVote,
} from '../domain/filing-suggestions.js';
import { panelsItSat, placementAsOf } from './placement-then.js';
import { NOTES_INSIDE_READ, addressesOfYourConnections, whereAddressesSit, type AddressSeen, type CompanySeen, type NoteCounted } from '../domain/addresses.js';
import type { FilingRow, HeldFiling } from '../domain/filings.js';
import type { ChildRow, ClaudeDestination, ClosedCount, FiledHow, FilingSuggestion, SettledGuide } from '@cockpit/shared';
import { isChatSource } from '@cockpit/shared';
import type { JudgeableItem, TextCorrectionEntry } from '../domain/text-corrections.js';
import type { QueuedRewriteAttempt, RewriteHistoryEntryRow, RewriteOutcome } from '../domain/rewrite-history.js';
import {
  accountEmailAddress,
  accountFollowUps,
  accountItemFormPresentation,
  accountGuides,
  agentRunActivity,
  agentRuns,
  claudeStarts,
  agents,
  associations,
  attachments,
  commands,
  connectionFailures,
  connectorAccounts,
  dashboards,
  decisionHistory,
  filingDecisions,
  duplicateSettlements,
  itemAdditions,
  itemChildren,
  itemConversations,
  itemDuplicates,
  itemMeanings,
  items,
  layoutRows,
  layouts,
  panelItems,
  panelPlacements,
  panels,
  pulledLinks,
  rewriteHistory,
  series,
  seriesPanels,
  textCorrections,
  workspaces,
} from './schema.js';

/**
 * Repositories: the only place queries live. Every query filters on tenant_id
 * (architecture, "Security": workspace scoping is enforced server-side, the
 * UI's scoping is presentation, not protection).
 *
 * The filter is not redundant now that a store holds exactly one account. It is
 * what turns a request that reached the wrong store into no rows rather than
 * somebody else's items - see "One store per account, and `tenant_id` stays".
 */

/**
 * The columns a workspace is read by, named one by one: the wire shape less
 * the three colours `wireWorkspace` derives.
 *
 * **Spelled out rather than left to a bare `select()`, and that is the whole
 * point of it.** Drizzle builds a bare `select()`'s field list from every
 * column declared on the table, so the SQL it sends names each one - including
 * the ones this service has no use for. Measured, not assumed: it emitted
 * `select "id", "tenant_id", "name", "folded_name", "slug", "color",
 * "created_at", "deleted_at" from "workspaces"`.
 *
 * That is what makes dropping a column a two-release job rather than one, and
 * naming the columns here is the first of those releases. A column this list
 * does not mention can be dropped by a later release without the code running
 * at that moment - which is this one - ever noticing. Drop one out from under a
 * bare `select()` and every read of the table fails instead, which is not a
 * degraded workspace list: it is no page at all.
 *
 * So: add a column here only when something reads it, and take it out one
 * release before the migration that drops it. The rule has a test -
 * "a workspace is read by the columns it is read by" in
 * tests/integration/accounts/workspace-reads.test.ts - which drops a column nothing
 * needs and asks for a workspace anyway.
 */
const workspaceColumns = {
  id: workspaces.id,
  tenantId: workspaces.tenantId,
  name: workspaces.name,
  color: workspaces.color,
};

/**
 * A workspace as the wire carries it: the stored accent, with the band, top bar
 * and page grey filled in from the palette entry that accent names (the default
 * theme's for an accent not in the palette). Only the accent is stored; the
 * wire keeps all four so a tab on an older build still parses and paints the
 * workspace.
 */
function wireWorkspace(row: { id: string; tenantId: string; name: string; color: string }): Workspace {
  const theme = themeOf(row.color);
  return { ...row, bar: theme.bar, ground: theme.ground, header: theme.header };
}

/** A deleted workspace is tombstoned, so every read of one filters it out. */
const live = (tenantId: string) =>
  and(eq(workspaces.tenantId, tenantId), isNull(workspaces.deletedAt));

/**
 * Every live workspace, in the order they sit in the tabs ("Reorder
 * workspaces", issue 31).
 *
 * The order is carried by the array and not by a field of it, which is why
 * `position` is absent from the columns above and named here instead: nothing
 * outside this ordering reads it, and a client that had it would only be able
 * to get it wrong. `created_at` breaks a tie, so two workspaces that somehow
 * share a position are still in a stable order rather than whichever one
 * SQLite reaches first.
 *
 * `position` is therefore a column this file *reads*, unlike `folded_name`, and
 * the two-release rule in the comment above applies to it in full: taking it
 * out from under this ORDER BY is a failed read, not a degraded one. A
 * qualified `"workspaces"."position"` raises "no such column" rather than
 * falling back to a string literal the way a bare quoted name does.
 */
export function listWorkspaces(db: AccountDb, tenantId: string): Workspace[] {
  return db
    .select(workspaceColumns)
    .from(workspaces)
    .where(live(tenantId))
    .orderBy(workspaces.position, workspaces.createdAt)
    .all()
    .map(wireWorkspace);
}

/**
 * The highest position any of this account's workspaces holds, or null when it
 * has none at all - so a new one can be put after every workspace there is.
 *
 * Deleted workspaces count. They are filtered out of every read, so reusing
 * their positions would be harmless; not reusing them is one fewer thing to
 * hold in mind, and it keeps the numbers of an account's workspaces telling the
 * truth about the order they were in.
 */
export function lastWorkspacePosition(db: AccountDb, tenantId: string): number | null {
  const row = db
    .select({ highest: max(workspaces.position) })
    .from(workspaces)
    .where(eq(workspaces.tenantId, tenantId))
    .get();
  return row?.highest ?? null;
}

export function getWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
): Workspace | null {
  const row = db
    .select(workspaceColumns)
    .from(workspaces)
    .where(and(live(tenantId), eq(workspaces.id, workspaceId)))
    .get();
  return row ? wireWorkspace(row) : null;
}

/**
 * Writes a new workspace, naming only the columns it stores.
 *
 * **Raw SQL rather than `insert(workspaces).values(...)`, because drizzle puts
 * every column with a default into the statement**, which would name any such
 * column a later release drops. A conflict on the id is a replayed create and
 * writes nothing; a conflict on the name raises, as the index is for.
 */
export function insertWorkspace(
  db: Pick<AccountDb, 'run'>,
  row: {
    id: string;
    tenantId: string;
    name: string;
    foldedName: string;
    color: string;
    position: number;
    createdAt: string;
    deletedAt: string | null;
  },
): void {
  db.run(
    sql`INSERT INTO workspaces (id, tenant_id, name, folded_name, color, position, created_at, deleted_at)
        VALUES (${row.id}, ${row.tenantId}, ${row.name}, ${row.foldedName}, ${row.color}, ${row.position}, ${row.createdAt}, ${row.deletedAt})
        ON CONFLICT (id) DO NOTHING`,
  );
}

/**
 * The columns a dashboard is read by, named one by one for the reason the
 * workspace ones are: a bare `select()` names every column of the table, which
 * makes dropping one a two-release job. `folded_name` is deliberately not among
 * them - nothing outside the index reads it.
 *
 * **`position` is not among them either, and is not droppable for it.** It is
 * read by `listDashboards`'s ORDER BY below, so the two-release rule applies to
 * it in full, for the reason and by the measurement written out on
 * `listWorkspaces` above.
 */
const dashboardColumns = {
  id: dashboards.id,
  tenantId: dashboards.tenantId,
  workspaceId: dashboards.workspaceId,
  name: dashboards.name,
};

/**
 * A workspace's dashboards in the order they sit in the bar ("Reorder a
 * workspace's dashboards by dragging their tabs", issue 503). Tombstoned ones
 * are left out the way tombstoned workspaces are.
 *
 * `createdAt` breaks the tie, which is what a workspace nobody has ever
 * reordered leans on entirely - see `position` in schema.ts for why every row
 * of one holds the same number.
 */
export function listDashboards(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
): Dashboard[] {
  return db
    .select(dashboardColumns)
    .from(dashboards)
    .where(
      and(
        eq(dashboards.tenantId, tenantId),
        eq(dashboards.workspaceId, workspaceId),
        isNull(dashboards.deletedAt),
      ),
    )
    .orderBy(dashboards.position, dashboards.createdAt)
    .all();
}

/**
 * The highest place any of this workspace's dashboards holds, deleted ones
 * included, or null where it has none - what a dashboard added now goes after.
 *
 * The highest rather than how many are live, the same distinction
 * `lastWorkspacePosition` carries: deleting the dashboards at 0 and 1 leaves one
 * survivor at 2, and counting the live ones would put the next one in front of
 * it rather than at the end of the bar it was meant to join.
 */
export function lastDashboardPosition(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
): number | null {
  const row = db
    .select({ highest: max(dashboards.position) })
    .from(dashboards)
    .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.workspaceId, workspaceId)))
    .get();
  return row?.highest ?? null;
}

/** One live dashboard of one workspace, or null - the check every panel change starts from. */
export function getDashboard(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  dashboardId: string,
): Dashboard | null {
  return (
    db
      .select(dashboardColumns)
      .from(dashboards)
      .where(
        and(
          eq(dashboards.tenantId, tenantId),
          eq(dashboards.workspaceId, workspaceId),
          eq(dashboards.id, dashboardId),
          isNull(dashboards.deletedAt),
        ),
      )
      .get() ?? null
  );
}

/**
 * Whether a Panel is there to be read: not tombstoned, and not a Panel of text.
 * **Every read of a Panel asks this**, so none treats it as anything else.
 *
 * `0124-text-panels-deleted` tombstoned every Panel of text once, but an older
 * release re-promoted after it ran can make another, which the change, being
 * recorded, never meets. Hidden rather than deleted: a read cannot write, and
 * such a Panel would otherwise read as an empty Panel of items that Items can
 * be filed onto. `add_panel` refuses the kind itself (command-service.ts).
 */
function panelIsLive(panel: { deletedAt: Column | SQLWrapper; kind: Column | SQLWrapper } = panels) {
  return sql`(${panel.deletedAt} IS NULL AND ${panel.kind} <> 'text')`;
}

/**
 * The columns a panel is read by, named one by one for the reason the workspace
 * and dashboard ones are: a bare `select()` names every column of the table,
 * which makes dropping one a two-release job. `folded_name` is deliberately not
 * among them - nothing outside the index reads it.
 */
const panelColumns = {
  id: panels.id,
  tenantId: panels.tenantId,
  dashboardId: panels.dashboardId,
  name: panels.name,
  // What the panel is made of. Every screen that draws a panel reads it, so it
  // travels in the snapshot like the name does.
  kind: panels.kind,
  // Whether proposals leave a Panel of items out.
  neverPropose: panels.neverPropose,
  // What a Filter gathers.
  filterConditions: panels.filterConditions,
  // How a panel of items is sorted, or null for Manual.
  sortCriteria: panels.sortCriteria,
  // The narrowest a column may be, or null for one list.
  columns: panels.columns,
  // The colour its header and border are drawn in, or null for None.
  colour: panels.colour,
  // The stage list its board draws, or null for none.
  stageListId: panels.stageListId,
  // Whether it is drawn as a list, a board by step or a board by due date, or null for a list.
  view: panels.view,
  // Where New section goes in an Item's description, or null for the bottom.
  newSectionsAt: panels.newSectionsAt,
  // Whether it draws a heading per category, or null for what its stored sort says.
  showCategories: panels.showCategories,
};

/**
 * One stored panel as everything outside this file reads it: its kind as
 * stored, whatever it is, and what it holds and how it is sorted as the parsed
 * shapes rather than the text of two columns.
 *
 * **A kind this release cannot draw is read as it is** ("Whiteboard Panels:
 * Panel kinds are a database rule…", issue 1916), never refused: the Workspace
 * read carries it, and the Dashboard draws it as an empty Panel. A stored
 * `text` never reaches here (`panelIsLive`).
 */
function panelAsRead(row: PanelRowRead): Panel {
  const { filterConditions, sortCriteria, columns: storedColumns, colour: storedColour, view: storedView, newSectionsAt: storedNewSectionsAt, showCategories: storedShowCategories, ...rest } = row;
  // Only a Filter has conditions to read.
  const filter = panelGathers(rest) ? (panelFilterFrom(filterConditions) ?? NO_CONDITIONS) : null;
  // The sort without Category, and whether categories show: read from both columns together, nothing rewritten (issue 2017).
  const { sort, showCategories } = panelCategoriesAndSortFrom(sortCriteria, storedShowCategories, panelTakesItems(rest));
  // A name this release cannot read is one list, as a sort it cannot read is Manual.
  const columns = panelColumnsSchema.safeParse(storedColumns).data ?? null;
  // Likewise a colour this release has no swatch for is None.
  const colour = swatchSchema.safeParse(storedColour).data ?? null;
  // And a view it cannot read is the list ("Board view: a Panel can only be a list", issue 1896).
  const view = panelViewSchema.safeParse(storedView).data ?? null;
  // And a place it cannot read is the bottom ("Description notebook: today's notes need a heading typed by hand", issue 1959).
  const newSectionsAt = panelNewSectionsAtSchema.safeParse(storedNewSectionsAt).data ?? null;
  return { ...rest, filter, sort, showCategories, columns, colour, view, newSectionsAt };
}

/** What `panelColumns` selects, before `panelAsRead` turns it into a `Panel`. */
type PanelRowRead = Omit<Panel, 'kind' | 'filter' | 'sort' | 'columns' | 'colour' | 'view' | 'newSectionsAt' | 'showCategories'> & {
  kind: StoredPanelKind;
  filterConditions: string | null;
  sortCriteria: string | null;
  columns: string | null;
  colour: string | null;
  view: string | null;
  newSectionsAt: string | null;
  showCategories: number | null;
};

/**
 * A dashboard's panels, oldest first, which is the order they are drawn in
 * before the dashboard has a layout. Tombstoned ones are left out the way
 * tombstoned dashboards are.
 */
export function listPanels(db: AccountDb, tenantId: string, dashboardId: string): Panel[] {
  return db
    .select(panelColumns)
    .from(panels)
    .where(
      and(
        eq(panels.tenantId, tenantId),
        eq(panels.dashboardId, dashboardId),
        panelIsLive(),
      ),
    )
    .orderBy(panels.createdAt, panelsInTheOrderMade)
    .all()
    .map(panelAsRead);
}

/**
 * The names a dashboard's Panels hold in `panels_dashboard_live_folded_name`:
 * every row not tombstoned, a Panel of text `panelIsLive` hides included, so a
 * name one holds is refused as taken rather than failing at the index.
 */
export function panelNamesTaken(db: AccountDb, tenantId: string, dashboardId: string): { id: string; name: string }[] {
  return db
    .select({ id: panels.id, name: panels.name })
    .from(panels)
    .where(and(eq(panels.tenantId, tenantId), eq(panels.dashboardId, dashboardId), isNull(panels.deletedAt)))
    .all();
}

/**
 * Two Panels made in the same instant in the order they were written, which
 * the order on `created_at` alone leaves to however SQLite plans the read.
 */
const panelsInTheOrderMade = sql`"panels"."rowid"`;

/** One live panel, wherever it sits. Its `dashboardId` is what the changes to it scope by. */
export function getPanel(db: AccountDb, tenantId: string, panelId: string): Panel | null {
  const row =
    db
      .select(panelColumns)
      .from(panels)
      .where(and(eq(panels.tenantId, tenantId), eq(panels.id, panelId), panelIsLive()))
      .get() ?? null;
  return row === null ? null : panelAsRead(row);
}

/**
 * The workspace a live panel is in, or null for a panel that is deleted, one
 * whose dashboard is deleted, and one this account never held - the three a
 * read of one Panel cannot tell apart and must not ("Read a Panel from an app
 * allowed only to read", issue 1445). The workspace's own tombstone is the
 * caller's to check, as `snapshot`'s is.
 */
export function workspaceOfPanel(db: AccountDb, tenantId: string, panelId: string): string | null {
  const row = db
    .select({ workspaceId: dashboards.workspaceId })
    .from(panels)
    .innerJoin(dashboards, eq(panels.dashboardId, dashboards.id))
    .where(
      and(
        eq(panels.tenantId, tenantId),
        eq(panels.id, panelId),
        panelIsLive(),
        isNull(dashboards.deletedAt),
      ),
    )
    .get();
  return row?.workspaceId ?? null;
}

/**
 * Every live panel of every live dashboard of one workspace, oldest first.
 *
 * The workspace rather than the dashboard, because that is the scope of the
 * snapshot: the client switches between a workspace's dashboards without a
 * round trip (architecture, "The read model: persisted snapshot, revalidate,
 * push"), so all of them arrive together or switching would go to the network.
 *
 * The join is on the dashboard's tombstone as well as the panel's. A panel of a
 * deleted dashboard is not on any screen there is, and leaving it in would let
 * the list of dashboards count panels nobody can reach.
 */
export function listPanelsInWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
): Panel[] {
  return db
    .select(panelColumns)
    .from(panels)
    .innerJoin(dashboards, eq(panels.dashboardId, dashboards.id))
    .where(
      and(
        eq(panels.tenantId, tenantId),
        eq(dashboards.workspaceId, workspaceId),
        panelIsLive(),
        isNull(dashboards.deletedAt),
      ),
    )
    .orderBy(panels.createdAt, panelsInTheOrderMade)
    .all()
    .map(panelAsRead);
}

/** One layout, or null. Layouts are deleted rather than tombstoned, so there is nothing to filter. */
export function getLayout(
  db: AccountDb,
  tenantId: string,
  layoutId: string,
): { id: string; dashboardId: string } | null {
  return (
    db
      .select({ id: layouts.id, dashboardId: layouts.dashboardId })
      .from(layouts)
      .where(and(eq(layouts.tenantId, tenantId), eq(layouts.id, layoutId)))
      .get() ?? null
  );
}

/** A dashboard's one layout, or null where nobody has arranged it yet. */
export function layoutOfDashboard(
  db: AccountDb,
  tenantId: string,
  dashboardId: string,
): { id: string } | null {
  return (
    db
      .select({ id: layouts.id })
      .from(layouts)
      .where(and(eq(layouts.tenantId, tenantId), eq(layouts.dashboardId, dashboardId)))
      .get() ?? null
  );
}

/** The ids of one dashboard's layouts, which is all a new panel needs to reach every one of them. */
export function listLayoutIds(db: AccountDb, tenantId: string, dashboardId: string): string[] {
  return db
    .select({ id: layouts.id })
    .from(layouts)
    .where(and(eq(layouts.tenantId, tenantId), eq(layouts.dashboardId, dashboardId)))
    .orderBy(layouts.createdAt)
    .all()
    .map((row) => row.id);
}

/**
 * One layout's rows, in order. What a panel being added needs: it goes in a row
 * of its own under everything already there, so the last index is the question.
 */
export function listLayoutRows(
  db: AccountDb,
  tenantId: string,
  layoutId: string,
): LayoutRowRow[] {
  return db
    .select({
      tenantId: layoutRows.tenantId,
      layoutId: layoutRows.layoutId,
      rowIndex: layoutRows.rowIndex,
      height: layoutRows.height,
      title: layoutRows.title,
    })
    .from(layoutRows)
    .where(and(eq(layoutRows.tenantId, tenantId), eq(layoutRows.layoutId, layoutId)))
    .orderBy(asc(layoutRows.rowIndex))
    .all();
}

/** One layout's rows as the snapshot draws them, which is what a save from a tab that predates Sections is placed against. */
export function storedRowsOf(db: AccountDb, tenantId: string, layoutId: string): LayoutRow[] {
  return rowsOf(listLayoutRows(db, tenantId, layoutId), listPlacements(db, tenantId, layoutId));
}

/** One layout's cells, in the order they are drawn in: by row, then along it. */
export function listPlacements(db: AccountDb, tenantId: string, layoutId: string): PlacementRow[] {
  return db
    .select({
      tenantId: panelPlacements.tenantId,
      layoutId: panelPlacements.layoutId,
      panelId: panelPlacements.panelId,
      rowIndex: panelPlacements.rowIndex,
      position: panelPlacements.position,
      span: panelPlacements.span,
    })
    .from(panelPlacements)
    .where(and(eq(panelPlacements.tenantId, tenantId), eq(panelPlacements.layoutId, layoutId)))
    // The panel id as a last key, so two cells that somehow share a place in a
    // row still come back in the same order twice rather than in whichever
    // order the table happens to hand them over.
    .orderBy(
      asc(panelPlacements.rowIndex),
      asc(panelPlacements.position),
      asc(panelPlacements.panelId),
    )
    .all();
}

/**
 * Every layout of every live dashboard of one workspace, each carrying its own
 * arrangement.
 *
 * Two queries rather than one join, and assembled here: a join would repeat
 * every layout once per placement and the rows would have to be regrouped
 * anyway, and this way a workspace whose dashboards have no layouts at all -
 * which is every workspace until somebody drags something - costs one query and
 * stops.
 *
 * At most one per dashboard, so the order is only there to be stable: oldest
 * first, the id breaking a tie.
 */
export function listLayoutsInWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
): Layout[] {
  const found = db
    .select({
      id: layouts.id,
      tenantId: layouts.tenantId,
      dashboardId: layouts.dashboardId,
    })
    .from(layouts)
    .innerJoin(dashboards, eq(layouts.dashboardId, dashboards.id))
    .where(
      and(
        eq(layouts.tenantId, tenantId),
        eq(dashboards.workspaceId, workspaceId),
        isNull(dashboards.deletedAt),
      ),
    )
    .orderBy(layouts.createdAt, layouts.id)
    .all();
  if (found.length === 0) return [];

  // Reached by the same join as the layouts above rather than by naming the
  // ids just found. Naming them bound one variable per layout, which SQLite
  // refuses past a limit - and it refused the *whole* workspace read, so a
  // workspace stopped painting entirely once it had accumulated enough layouts,
  // which is one per dashboard and nothing unusual. The join binds the
  // workspace and nothing that grows.
  //
  // No filter on the panels being live, deliberately: deleting a panel takes
  // its placements with it in the same transaction (command-service.ts), so
  // the one placement naming a Panel the snapshot leaves out is a Panel of text
  // an older release made (`panelIsLive`), which keeps its place. The screen
  // drawing these drops a placement whose panel is not in the snapshot it
  // holds, as it does in a browser looking at a copy from before a delete.
  const arrangements = db
    .select({
      layoutId: panelPlacements.layoutId,
      panelId: panelPlacements.panelId,
      rowIndex: panelPlacements.rowIndex,
      position: panelPlacements.position,
      span: panelPlacements.span,
    })
    .from(panelPlacements)
    .innerJoin(layouts, eq(panelPlacements.layoutId, layouts.id))
    .innerJoin(dashboards, eq(layouts.dashboardId, dashboards.id))
    .where(
      and(
        eq(panelPlacements.tenantId, tenantId),
        eq(dashboards.workspaceId, workspaceId),
        isNull(dashboards.deletedAt),
      ),
    )
    .orderBy(
      asc(panelPlacements.rowIndex),
      asc(panelPlacements.position),
      asc(panelPlacements.panelId),
    )
    .all();

  const heights = db
    .select({
      layoutId: layoutRows.layoutId,
      rowIndex: layoutRows.rowIndex,
      height: layoutRows.height,
      title: layoutRows.title,
    })
    .from(layoutRows)
    .innerJoin(layouts, eq(layoutRows.layoutId, layouts.id))
    .innerJoin(dashboards, eq(layouts.dashboardId, dashboards.id))
    .where(
      and(
        eq(layoutRows.tenantId, tenantId),
        eq(dashboards.workspaceId, workspaceId),
        isNull(dashboards.deletedAt),
      ),
    )
    .orderBy(asc(layoutRows.rowIndex))
    .all();

  return found.map((layout) => ({
    ...layout,
    rows: rowsOf(
      heights.filter((row) => row.layoutId === layout.id),
      arrangements.filter((cell) => cell.layoutId === layout.id),
    ),
  }));
}

/**
 * One layout's rows, assembled from the two lists that carry them.
 *
 * **The rows are what the arrangement is**, so a row with no cells and no title
 * is dropped rather than drawn: a save writes both lists in one transaction and
 * never leaves an empty one behind, but a row whose only panel was deleted is
 * exactly that state, and a blank line on the dashboard is not what a deleted
 * panel should look like. **A titled row is a Section** and is kept with no
 * cells, which is all it ever holds; a row of Panels carries no title at all,
 * so it reads exactly as it did before Sections.
 *
 * Both lists arrive ordered, so this only groups.
 */
function rowsOf(
  heights: readonly { rowIndex: number; height: number | null; title: string | null }[],
  cells: readonly { panelId: string; rowIndex: number; span: number }[],
): LayoutRow[] {
  return heights
    .map((row): LayoutRow => ({
      height: row.height,
      ...(row.title === null ? {} : { title: row.title }),
      cells: cells
        .filter((cell) => cell.rowIndex === row.rowIndex)
        .map(({ panelId, span }) => ({ panelId, span })),
    }))
    .filter((row) => row.cells.length > 0 || row.title !== undefined);
}

/**
 * The columns an item is read by, named for the reason `workspaceColumns` above
 * is named: a bare `select()` names every column the table declares, so the
 * three dead ones would come back on every read and a later release could not
 * drop them without breaking this one.
 *
 * Here it does a second job. `status`, `focus_horizon` and `snoozed_until` are
 * no longer part of what an Item *is* ("An item is either yours to deal with or
 * finished with", issue 154), and leaving them out here is what makes that true
 * of the rows this returns rather than only of the type describing them.
 */
const itemColumns = {
  id: items.id,
  tenantId: items.tenantId,
  workspaceId: items.workspaceId,
  workspaceDecided: items.workspaceDecided,
  /**
   * Where the Item came from, which is two columns and one answer ("Save a
   * Teams message to Cockpit", issue 486): `source_connector` wherever a
   * connector or front door is named, and `source` everywhere else. Coalesced
   * here, so nothing above this file has to know that a CHECK on a table with
   * four children is why there are two (`STORED_SOURCES`, schema.ts).
   */
  source: sql<Source>`coalesce(${items.sourceConnector}, ${items.source})`.as('source'),
  sourceId: items.sourceId,
  sourceLink: items.sourceLink,
  sender: items.sender,
  sourceTimestamp: items.sourceTimestamp,
  capturedMessage: items.capturedMessage,
  capturedTimeZone: items.capturedTimeZone,
  title: items.title,
  description: items.description,
  textsSettledAt: items.textsSettledAt,
  textsProposedAt: items.textsProposedAt,
  readings: items.readings,
  proposedPanelId: items.proposedPanelId,
  proposedPanelReason: items.proposedPanelReason,
  proposedPanelFit: items.proposedPanelFit,
  filingSuggestions: items.filingSuggestions,
  sourceResolvedAt: items.sourceResolvedAt,
  nextAction: items.nextAction,
  completedAt: items.completedAt,
  startedAt: items.startedAt,
  waitingSince: items.waitingSince,
  stageId: items.stageId,
  endingId: items.endingId,
  category: items.category,
  colour: items.colour,
  priority: items.priority,
  prioritySetAt: items.prioritySetAt,
  dueDate: items.dueDate,
  dueDateSetAt: items.dueDateSetAt,
  dueDateChosenAt: items.dueDateChosenAt,
  seriesId: items.seriesId,
  repeatFrequency: items.repeatFrequency,
  repeatAnchorOn: items.repeatAnchorOn,
  repeatTimeZone: items.repeatTimeZone,
  thumbnailAttachmentId: items.thumbnailAttachmentId,
  unseen: items.unseen,
  deletedAt: items.deletedAt,
  createdAt: items.createdAt,
  updatedAt: items.updatedAt,
  childrenCount: items.childrenCount,
  childrenDone: items.childrenDone,
};

/**
 * Which of a Workspace's Items a read carries, with their rows ("Open a
 * Workspace without its finished Items", issue 1435):
 *
 * - `every`: every one, finished ones included, as a Panel's read for an app is
 *   made;
 * - `finished`: the finished ones not dismissed, *All items*' own read;
 * - `{ finishedAfter }`: the Workspace's read, its open Items and those finished
 *   after that moment (`finishedKeptAfter`, domain/workspace-read.ts);
 * - `{ itemIds }`: just those, a page of an ending row's.
 *
 * Asked of the Item a row belongs to, so a left-out Item's filings, files and
 * associations leave with it.
 */
export type ItemsOfTheRead = 'every' | 'finished' | { finishedAfter: string } | { itemIds: readonly string[] };

export function itemsOfTheRead(of: ItemsOfTheRead) {
  if (of === 'every') return undefined;
  if (of === 'finished') return and(isNotNull(items.completedAt), isNull(items.deletedAt));
  // The Items of one page of an ending row ("Endings: the board's Done column forgets closings after a day", issue 1958).
  if ('itemIds' in of) return of.itemIds.length === 0 ? sql`0` : inArray(items.id, [...of.itemIds]);
  return or(isNull(items.completedAt), gt(items.completedAt, of.finishedAfter), onAWhiteboard());
}

/**
 * An Item with a card on a live whiteboard Panel of a live Dashboard, which the
 * Workspace's read carries however long ago it was finished, so the card is
 * drawn from the Item's own row ("Brainstorming: give every Dashboard a
 * whiteboard of its own", issue 1829; "Whiteboard Panels: the whiteboard is a
 * pane every Dashboard carries…", issue 1917). One lookup by
 * `board_cards_tenant_item`, then the Panel and Dashboard by key, made only for
 * a finished Item older than the day, so the read grows with the cards placed.
 */
function onAWhiteboard() {
  return sql`EXISTS (SELECT 1 FROM board_cards bc JOIN panels bp ON bp.id = bc.panel_id JOIN dashboards bd ON bd.id = bp.dashboard_id
                      WHERE bc.tenant_id = ${items.tenantId} AND bc.item_id = ${items.id}
                        AND bc.deleted_at IS NULL AND bp.deleted_at IS NULL AND bp.kind = 'whiteboard' AND bd.deleted_at IS NULL)`;
}

/**
 * Open items: tombstoned rows stay in the store but never in the snapshot.
 *
 * **Dismissed items are left out here and finished ones are not**, which is
 * deliberate: a dismissed item is gone until something brings it back, while an
 * item marked done has to reach the browser for the bar offering to undo it to
 * have anything to put back ("Undo what just happened", issue 144). What keeps
 * a finished item off the lists is the client's own derivation. **The
 * Workspace's read keeps the last day's finished ones only** (`of`), which is
 * as long as the bar or an open form needs one.
 *
 * **Plus every item belonging to no workspace yet** ("Capture something before
 * you know which workspace it belongs to", issue 165): it is not clear where
 * one goes, so it is offered in every workspace's Inbox until somebody says.
 * The `or` sits inside the `and` rather than beside it, which is the whole of
 * the care this needs - hoisted out, it would return every tenant's dismissed
 * undecided items along with this workspace's own.
 */
export function listOpenItems(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  of: ItemsOfTheRead = 'every',
): Item[] {
  return db
    .select(itemColumns)
    .from(items)
    .where(
      and(
        eq(items.tenantId, tenantId),
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        isNull(items.deletedAt),
        itemsOfTheRead(of),
      ),
    )
    .orderBy(items.createdAt)
    .all();
}

/**
 * The Items a connected app's `find_items` searches ("Find items in Cockpit by
 * text and condition, over MCP", issue 1242): the account's, dismissed never,
 * finished ones only where asked, and one Workspace's where it is named.
 *
 * **Reads every row of the account, whichever Workspace is named.** The
 * Workspace condition is an `or` with the undecided Items, and no index holds
 * `workspace_decided`, so SQLite can use `items_tenant_workspace_status` for
 * the account alone (`EXPLAIN QUERY PLAN` says `tenant_id=?`). What a search
 * costs in rows read is therefore every Item the account holds, finished and
 * dismissed ones included, which is what `listOpenItems` costs a Workspace
 * opening. The rest of what is asked - text, priority, due, status - is
 * checked on the rows that come back (`domain/item-search.ts`).
 *
 * **A named Workspace also takes the Items belonging to none yet**, which sit
 * in every Workspace's Inbox until somebody says (`listOpenItems`). **An Item
 * of a deleted Workspace is on no screen**, so it is not found: deleting a
 * Workspace tombstones it alone and leaves its Items (`command-service.ts`).
 */
export function listItemsToSearch(
  db: AccountDb,
  tenantId: string,
  workspaceId: string | null,
  includeDone: boolean,
): Item[] {
  const liveWorkspaceIds = listWorkspaces(db, tenantId).map((workspace) => workspace.id);
  const inScope =
    workspaceId === null
      ? or(
          liveWorkspaceIds.length > 0 ? inArray(items.workspaceId, liveWorkspaceIds) : sql`0`,
          eq(items.workspaceDecided, false),
        )
      : or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false));
  return db
    .select(itemColumns)
    .from(items)
    .where(
      and(
        eq(items.tenantId, tenantId),
        inScope,
        isNull(items.deletedAt),
        includeDone ? undefined : isNull(items.completedAt),
      ),
    )
    .all();
}

/**
 * Where these Items are filed - their filings and the live Panels and
 * Dashboards those name - for the one page of Items a `find_items` reply
 * carries, and for nothing else ("Find items in Cockpit by text and condition,
 * over MCP", issue 1242).
 *
 * **Read the way a Workspace's snapshot is** (`listFilingsInWorkspace`): a
 * filing of a deleted Panel or Dashboard is left out, which puts an Item back
 * in the Inbox, and a filing is read only on a Dashboard of the Item's own
 * Workspace. Panels come in tab order then creation order, which is the order
 * `placesFiledOn` names them in.
 */
export function placesOfItems(
  db: AccountDb,
  tenantId: string,
  itemIds: readonly string[],
): { filings: Filing[]; panels: Panel[]; dashboards: Dashboard[]; parents: { childId: string; title: string }[] } {
  if (itemIds.length === 0) return { filings: [], panels: [], dashboards: [], parents: [] };
  const filings = db
    .select({ panelId: panelItems.panelId, itemId: panelItems.itemId, position: panelItems.position })
    .from(panelItems)
    .innerJoin(panels, eq(panelItems.panelId, panels.id))
    .innerJoin(dashboards, eq(panels.dashboardId, dashboards.id))
    .innerJoin(items, eq(panelItems.itemId, items.id))
    .where(
      and(
        eq(panelItems.tenantId, tenantId),
        inArray(panelItems.itemId, [...itemIds]),
        eq(items.workspaceId, dashboards.workspaceId),
        panelIsLive(),
        isNull(dashboards.deletedAt),
      ),
    )
    .orderBy(asc(panelItems.position))
    .all();
  // The open Items holding them ("Brainstorming: an Item can't hold other Items", issue 1825), named as their rows are:
  // a finished one keeps nothing out of the Inbox ("An open Item inside only a finished Item shows in no list", issue
  // 1852). A Panel is no parent ("Brainstorming: a Panel is an Item nobody can open", issue 1846).
  const parent = alias(items, 'parent');
  const parents = db
    .select({ childId: itemChildren.childId, title: parent.title })
    .from(items)
    .innerJoin(itemChildren, heldBy(items.id, items.tenantId))
    .innerJoin(parent, eq(parent.id, itemChildren.parentId))
    .where(
      and(
        eq(items.tenantId, tenantId),
        inArray(items.id, [...itemIds]),
        eq(parent.workspaceId, items.workspaceId),
        isNull(parent.deletedAt),
        isNull(parent.completedAt),
      ),
    )
    .orderBy(asc(parent.title))
    .all();
  const panelIds = [...new Set(filings.map((filing) => filing.panelId))];
  if (panelIds.length === 0) return { filings, panels: [], dashboards: [], parents };
  const filedPanels = db
    .select(panelColumns)
    .from(panels)
    .innerJoin(dashboards, eq(panels.dashboardId, dashboards.id))
    .where(and(eq(panels.tenantId, tenantId), inArray(panels.id, panelIds)))
    .orderBy(dashboards.position, dashboards.createdAt, panels.createdAt)
    .all()
    .map(panelAsRead);
  const dashboardIds = [...new Set(filedPanels.map((panel) => panel.dashboardId))];
  const filedDashboards = db
    .select(dashboardColumns)
    .from(dashboards)
    .where(and(eq(dashboards.tenantId, tenantId), inArray(dashboards.id, dashboardIds)))
    .all();
  return { filings, panels: filedPanels, dashboards: filedDashboards, parents };
}

/**
 * How many finished Items the Workspace's read leaves out (`listOpenItems`
 * with `finishedAfter`): those finished at or before that moment and not
 * dismissed, counted with the same `or`, so deleting the Workspace still names
 * every Item it hides ("Open a Workspace without its finished Items", issue
 * 1435).
 */
export function countFinishedLeftOut(db: AccountDb, tenantId: string, workspaceId: string, finishedAfter: string): number {
  return (
    db
      .select({ count: sql<number>`count(*)` })
      .from(items)
      .where(
        and(
          eq(items.tenantId, tenantId),
          or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
          isNull(items.deletedAt),
          lte(items.completedAt, finishedAfter),
          // One on a whiteboard is in the read (`itemsOfTheRead`).
          sql`NOT ${onAWhiteboard()}`,
        ),
      )
      .get()?.count ?? 0
  );
}

/**
 * The title of the Item this one was merged into, or null where it was not
 * merged away ("Brainstorming: related loose notes can't be brought together",
 * issue 1826): the *Merged into …* a dismissed original is shown with.
 */
export function mergedIntoTitle(db: AccountDb, tenantId: string, itemId: string): string | null {
  const original = db
    .select({ mergedIntoId: items.mergedIntoId })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), eq(items.id, itemId)))
    .get();
  if (!original?.mergedIntoId) return null;
  const into = db
    .select({ title: items.title })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), eq(items.id, original.mergedIntoId)))
    .get();
  return into ? into.title.trim() || 'Untitled' : null;
}

/**
 * The Workspace's finished Items: the ones `listOpenItems` returns that are
 * marked done ("Fetch a Workspace's finished Items the first time All items
 * opens", issue 1434), dismissed ones left out as there. **Every one, with no
 * page**: *All items* draws them whole, once, and pages only what it draws. The
 * same `or` as `listOpenItems`: a finished Item belonging to no Workspace is
 * listed in every one, as *All items* has listed it.
 */
export function listFinishedItems(db: AccountDb, tenantId: string, workspaceId: string): Item[] {
  return db
    .select(itemColumns)
    .from(items)
    .where(
      and(
        eq(items.tenantId, tenantId),
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        isNotNull(items.completedAt),
        isNull(items.deletedAt),
      ),
    )
    .orderBy(items.createdAt)
    .all();
}

/**
 * How many Items each of these Panels has closed that the Workspace's read leaves out (`listOpenItems` with
 * `finishedAfter`), by the ending each was closed with, null for none ("Endings: the board's Done column forgets
 * closings after a day", issue 1958). The same Items `countFinishedLeftOut` counts, narrowed to a Panel's filings, so
 * the board adds the last day's Items it holds to these and every closing is counted once.
 *
 * **Read from the Panel's filings** (`closedOnPanel`): never the Workspace's Items, however many it holds.
 */
export function countClosedLeftOut(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  panelIds: readonly string[],
  finishedAfter: string,
): ClosedCount[] {
  return panelIds.flatMap((panelId) =>
    closedCountsQuery(db, tenantId, workspaceId, panelId, finishedAfter)
      .all()
      .map(({ endingId, count }) => ({ panelId, endingId, count })),
  );
}

/** `countClosedLeftOut`'s query for one Panel, on its own so a test can read its plan. */
export function closedCountsQuery(db: AccountDb, tenantId: string, workspaceId: string, panelId: string, finishedAfter: string) {
  return db
    .select({ endingId: items.endingId, count: sql<number>`count(*)` })
    .from(panelItems)
    // A cross join keeps SQLite to this order: the Panel's filings first, then each filed Item by its id. Left to the
    // planner it starts from every Item of the account.
    .crossJoin(items)
    .where(
      and(
        closedOnPanel(tenantId, workspaceId, panelId),
        lte(items.completedAt, finishedAfter),
        // One on a whiteboard is in the Workspace's read (`itemsOfTheRead`), which the board counts as held.
        sql`NOT ${onAWhiteboard()}`,
      ),
    )
    .groupBy(items.endingId);
}

/** Where an Item is closed and filed on this Panel, whichever way it was closed: the filter both closed reads share. */
function closedOnPanel(tenantId: string, workspaceId: string, panelId: string) {
  return and(
    eq(panelItems.tenantId, tenantId),
    eq(panelItems.panelId, panelId),
    eq(items.tenantId, tenantId),
    eq(items.id, panelItems.itemId),
    eq(items.workspaceId, workspaceId),
    isNotNull(items.completedAt),
    isNull(items.deletedAt),
  );
}

/** Where an ending row has read to: the finish time and id of the oldest Item it holds. */
export interface ClosedCursor {
  completedAt: string;
  id: string;
}

/**
 * One page of what a Panel has closed with one ending (null: with none), newest finished first, then by id so that two
 * closed in the same instant keep one order and none is read twice across pages. Asks for one more than `limit`, which
 * says whether an older page follows. Driven from the Panel's filings, as `countClosedLeftOut` is.
 */
export function closedPageQuery(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  panelId: string,
  endingId: string | null,
  after: ClosedCursor | null,
  limit: number,
) {
  return db
    .select(itemColumns)
    .from(panelItems)
    .crossJoin(items)
    .where(
      and(
        closedOnPanel(tenantId, workspaceId, panelId),
        endingId === null ? isNull(items.endingId) : eq(items.endingId, endingId),
        after
          ? or(
              sql`${items.completedAt} < ${after.completedAt}`,
              and(eq(items.completedAt, after.completedAt), sql`${items.id} < ${after.id}`),
            )
          : undefined,
      ),
    )
    .orderBy(desc(items.completedAt), desc(items.id))
    .limit(limit + 1);
}

/** A page of an ending row's Items, and whether older ones follow. */
export function listClosedPage(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  panelId: string,
  endingId: string | null,
  after: ClosedCursor | null,
  limit: number,
): { items: Item[]; more: boolean } {
  const read = closedPageQuery(db, tenantId, workspaceId, panelId, endingId, after, limit).all();
  return { items: read.slice(0, limit), more: read.length > limit };
}

export function getItem(db: AccountDb, tenantId: string, itemId: string): Item | null {
  return (
    db
      .select(itemColumns)
      .from(items)
      .where(and(eq(items.tenantId, tenantId), eq(items.id, itemId)))
      .get() ?? null
  );
}

/** What `storySources` reads. */
export interface StorySources {
  workspaceId: string;
  title: string;
  description: string | null;
  /** Whether the texts are yours (`textsSettledAt` set): a Merge's rewrite is then dropped. */
  textsSettled: boolean;
  /** The words a Merge's originals left on it as Additions, in the order written, at most `limit`: what its description is rewritten from. */
  left: string[];
  /** How many such words there are in all, of which `left` are the first. */
  leftInAll: number;
  children: { title: string; description: string | null }[];
  /** How many Items it holds in all, of which `children` are the first. */
  held: number;
}

/**
 * What a Merge's description is made from: the Item, and up to `limit` of what
 * it is about - first the words a Merge's originals left on it as Additions, in
 * the order written, then the Items it holds in its order, with the words each
 * carries. `held` counts both in all. Null where the Item is gone.
 */
export function storySources(
  db: AccountDb,
  tenantId: string,
  itemId: string,
  limit: number,
): StorySources | null {
  const holder = getItem(db, tenantId, itemId);
  if (!holder || holder.deletedAt) return null;
  const rows = db.all<{ title: string; description: string | null }>(
    sql`SELECT k.title AS title, k.description AS description
          FROM item_children c JOIN items k ON k.id = c.child_id
         WHERE c.tenant_id = ${tenantId} AND c.parent_id = ${itemId} AND c.deleted_at IS NULL AND k.deleted_at IS NULL
         ORDER BY c.position, c.created_at, c.child_id
         LIMIT ${limit}`,
  );
  // What a Merge's originals left, beside the Items it holds: an Item's own appended words are not Items it holds.
  const left = db
    .select({ message: itemAdditions.message })
    .from(itemAdditions)
    .where(and(eq(itemAdditions.tenantId, tenantId), eq(itemAdditions.itemId, itemId), isNotNull(itemAdditions.fromItemId)))
    // Written in the order they were said, so what shares a time keeps it.
    .orderBy(itemAdditions.createdAt, sql`rowid`)
    .limit(limit)
    .all()
    .map((addition) => ({ title: addition.message, description: null }));
  const leftInAll =
    left.length < limit
      ? left.length
      : (db.get<{ n: number }>(
          sql`SELECT count(*) AS n FROM item_additions WHERE tenant_id = ${tenantId} AND item_id = ${itemId} AND from_item_id IS NOT NULL`,
        )?.n ?? left.length);
  const children = [...left, ...rows].slice(0, limit);
  const leftWords = left.map((addition) => addition.title);
  const held = Math.max(holder.childrenCount ?? 0, rows.length) + leftInAll;
  return { workspaceId: holder.workspaceId, title: holder.title, description: holder.description, textsSettled: holder.textsSettledAt !== null, left: leftWords, leftInAll, children, held };
}

/** What `splitSources` reads: the Item's words, Additions and files, which `splitBlocksOf` makes blocks of. */
export interface SplitSources {
  workspaceId: string;
  workspaceDecided: boolean;
  title: string;
  description: string | null;
  additions: { id: string; message: string; createdAt: string }[];
  attachments: { id: string; filename: string; contentType: string }[];
}

/** What a Split is proposed and made from, or null where the Item is gone or dismissed ("Brainstorming: a note holding several ideas can't be taken apart", issue 1828). */
export function splitSources(db: AccountDb, tenantId: string, itemId: string): SplitSources | null {
  const item = getItem(db, tenantId, itemId);
  if (!item || item.deletedAt) return null;
  const additions = db
    .select({ id: itemAdditions.id, message: itemAdditions.message, createdAt: itemAdditions.createdAt })
    .from(itemAdditions)
    .where(and(eq(itemAdditions.tenantId, tenantId), eq(itemAdditions.itemId, itemId)))
    .orderBy(itemAdditions.createdAt, itemAdditions.id)
    .all();
  return {
    workspaceId: item.workspaceId,
    workspaceDecided: item.workspaceDecided,
    title: item.title,
    description: item.description,
    additions,
    attachments: listAttachmentsOfItem(db, tenantId, itemId),
  };
}

/** One series as its row holds it, with what each copy is made from, or null where the account has none by that id. */
export function getSeries(db: AccountDb, tenantId: string, seriesId: string): MasterRow | null {
  return (
    db
      .select({
        ...seriesRowColumns(),
        workspaceId: series.workspaceId,
        title: series.title,
        description: series.description,
        priority: series.priority,
      })
      .from(series)
      .where(and(eq(series.tenantId, tenantId), eq(series.id, seriesId)))
      .get() ?? null
  );
}

/**
 * The Panels a series files each copy on, top first, live or not - the caller
 * asks which still are ("Make each copy of a recurring item from its own
 * series", issue 1448).
 */
export function masterPanelIdsOf(db: AccountDb, tenantId: string, seriesId: string): string[] {
  return db
    .select({ panelId: seriesPanels.panelId })
    .from(seriesPanels)
    .where(and(eq(seriesPanels.tenantId, tenantId), eq(seriesPanels.seriesId, seriesId)))
    .orderBy(asc(seriesPanels.position), asc(seriesPanels.panelId))
    .all()
    .map((row) => row.panelId);
}

/**
 * The recurring items of one Workspace - the series that run and hold what each
 * copy is made from - soonest *Next on* first ("Make, change and delete
 * recurring items from the Recurring items modal", issue 1449). **Every one,
 * with no page**: a person's handful. Each carries the Panels it files on that
 * are still live in the Workspace and take Items, top first, since a Panel
 * deleted since is skipped when a copy is made and so is not offered again.
 * Read in three statements however many there are: a list of ids to look the
 * Panels up by would meet the store's limit on bound values.
 */
export function listRecurringItems(db: AccountDb, tenantId: string, workspaceId: string): RecurringItem[] {
  const running = and(
    eq(series.tenantId, tenantId),
    eq(series.workspaceId, workspaceId),
    isNull(series.stoppedAt),
    isNotNull(series.title),
  );
  const rows = db
    .select({ ...seriesColumns, workspaceId: series.workspaceId, title: series.title, description: series.description, priority: series.priority })
    .from(series)
    .where(running)
    .orderBy(series.nextOn, series.title, series.id)
    .all();
  const live = new Set(listPanelsInWorkspace(db, tenantId, workspaceId).filter(panelTakesItems).map((panel) => panel.id));
  const filedOn = new Map<string, string[]>();
  const filings = db
    .select({ seriesId: seriesPanels.seriesId, panelId: seriesPanels.panelId })
    .from(seriesPanels)
    .innerJoin(series, eq(series.id, seriesPanels.seriesId))
    .where(and(running, eq(seriesPanels.tenantId, tenantId)))
    .orderBy(asc(seriesPanels.position), asc(seriesPanels.panelId))
    .all();
  for (const { seriesId, panelId } of filings) {
    if (live.has(panelId)) filedOn.set(seriesId, [...(filedOn.get(seriesId) ?? []), panelId]);
  }
  return rows.map((row) => ({
    id: row.id,
    workspaceId,
    title: row.title ?? '',
    description: row.description ?? '',
    priority: row.priority,
    frequency: row.frequency,
    nextOn: row.nextOn,
    dueAfterDays: row.dueAfterDays,
    panelIds: filedOn.get(row.id) ?? [],
  }));
}

function seriesRowColumns() {
  return {
    ...seriesColumns,
    anchorOn: series.anchorOn,
    lastOn: series.lastOn,
    createdAt: series.createdAt,
    updatedAt: series.updatedAt,
  };
}

/**
 * Every series not yet stopped by deleting its recurring item ("Bring a repeating Item back on its day",
 * issue 1407) - what the account's alarm is set by and brings back. A handful
 * per account, so the day each is due on is worked out by the caller rather than
 * stored beside it.
 */
export function listRunningSeries(db: AccountDb, tenantId: string): SeriesRow[] {
  return db
    .select(seriesRowColumns())
    .from(series)
    .where(and(eq(series.tenantId, tenantId), isNull(series.stoppedAt)))
    .orderBy(series.createdAt, series.id)
    .all();
}

/**
 * The latest Item of a series, dismissed or not - what says whether the
 * previous one is still open when the next is due ("Make each copy of a
 * recurring item from its own series", issue 1448). Latest by when it was
 * made, which each occurrence is after the one before it (`occurrenceOf`).
 * Null where no Item names it yet.
 */
export function latestOccurrence(db: AccountDb, tenantId: string, seriesId: string): Item | null {
  return (
    db
      .select(itemColumns)
      .from(items)
      .where(and(eq(items.tenantId, tenantId), eq(items.seriesId, seriesId)))
      .orderBy(desc(items.createdAt), desc(items.id))
      .limit(1)
      .get() ?? null
  );
}

const seriesColumns = {
  id: series.id,
  tenantId: series.tenantId,
  frequency: series.frequency,
  nextOn: series.nextOn,
  dueAfterDays: series.dueAfterDays,
  timeZone: series.timeZone,
  stoppedAt: series.stoppedAt,
};

/**
 * Every series the Items of one Workspace name ("Repeat an Item on a schedule",
 * issue 1405), stopped ones included: an Item still names the series
 * deleting its recurring item stopped. **The same Items `listOpenItems` returns**, which is why this carries
 * the same `or`: an Item belonging to no Workspace is drawn in every one.
 */
export function listSeriesInWorkspace(db: AccountDb, tenantId: string, workspaceId: string): Series[] {
  return db
    // With the recurring item's own title and Workspace, which a copy's line and mark say ("Point a copy at its master, and retire the Repeats chip", issue 1450); null on a series never made into one.
    .selectDistinct({ ...seriesColumns, title: series.title, workspaceId: series.workspaceId })
    .from(series)
    .innerJoin(items, eq(items.seriesId, series.id))
    .where(
      and(
        eq(series.tenantId, tenantId),
        eq(items.tenantId, tenantId),
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        isNull(items.deletedAt),
      ),
    )
    .orderBy(series.createdAt)
    .all();
}

export function listAssociationsForWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  of: ItemsOfTheRead = 'every',
): Association[] {
  return db
    .select({
      id: associations.id,
      tenantId: associations.tenantId,
      itemId: associations.itemId,
      kind: associations.kind,
      label: associations.label,
      createdAt: associations.createdAt,
    })
    .from(associations)
    .innerJoin(items, eq(associations.itemId, items.id))
    // **The same items `listOpenItems` returns**, which is why this carries the
    // same `or`: an item belonging to no workspace is drawn in every workspace,
    // and a row drawn without the associations it has is a row saying something
    // untrue about itself.
    .where(
      and(
        eq(associations.tenantId, tenantId),
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        itemsOfTheRead(of),
      ),
    )
    .all();
}

/**
 * Every file attached to an Item of one Workspace ("Attach a file to an
 * item", issue 441) - metadata only, the same columns `attachmentSchema`
 * (`@cockpit/shared`) reads back and never the bytes, which live in R2.
 *
 * The same join and the same `or` `listAssociationsForWorkspace` above
 * carries, for the same reason: an Item belonging to no workspace yet is
 * drawn in every workspace's Inbox, so its attachments ride along with it.
 *
 * **Unlike that one, this excludes a dismissed Item's own** - deliberately,
 * where the other reads it as an existing gap rather than a convention to
 * copy: `listOpenItems` (the `items` this same snapshot carries) already
 * excludes a dismissed Item, and an attachment naming one absent from
 * `items` is a dangling reference nothing downstream expects.
 */
export function listAttachmentsInWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  /** Whose files: `finished` is what a Workspace's finished Items are read with ("Fetch a Workspace's finished Items the first time All items opens", issue 1434), `finishedAfter` the Workspace's own read ("Open a Workspace without its finished Items", issue 1435). */
  of: ItemsOfTheRead = 'every',
): Attachment[] {
  return db
    .select({
      id: attachments.id,
      tenantId: attachments.tenantId,
      itemId: attachments.itemId,
      filename: attachments.filename,
      size: attachments.size,
      contentType: attachments.contentType,
      createdAt: attachments.createdAt,
    })
    .from(attachments)
    .innerJoin(items, eq(attachments.itemId, items.id))
    .where(
      and(
        eq(attachments.tenantId, tenantId),
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        isNull(items.deletedAt),
        itemsOfTheRead(of),
      ),
    )
    .all();
}

/**
 * Every note added to an Item of one Workspace ("Capture append: add to the
 * Item you just captured with an Add to this button", issue 1640), oldest first
 * - the Items `listAttachmentsInWorkspace` above reads files for, by the same
 * join and for the same reasons, a dismissed Item's left out.
 */
export function listAdditionsInWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  of: ItemsOfTheRead = 'every',
): Addition[] {
  return db
    .select({
      id: itemAdditions.id,
      tenantId: itemAdditions.tenantId,
      itemId: itemAdditions.itemId,
      message: itemAdditions.message,
      createdAt: itemAdditions.createdAt,
      // Where a Merge brought them from, named on the *Details* tab ("Merge: an Item merged into another…", issue 2090).
      fromItemId: itemAdditions.fromItemId,
      fromTitle: sql<string | null>`(SELECT f.title FROM items f WHERE f.id = ${itemAdditions.fromItemId})`,
    })
    .from(itemAdditions)
    .innerJoin(items, eq(itemAdditions.itemId, items.id))
    .where(
      and(
        eq(itemAdditions.tenantId, tenantId),
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        isNull(items.deletedAt),
        itemsOfTheRead(of),
      ),
    )
    .orderBy(asc(itemAdditions.createdAt), asc(itemAdditions.id))
    .all();
}

/**
 * The conversation each Item of one Workspace follows at its source ("A Gmail
 * starred conversation is one Item whose status follows who wrote last", issue
 * 1705): the Items `listAdditionsInWorkspace` above reads notes for, joined by
 * Item - the table's primary key leads with it - so a Workspace with many
 * finished followed Items reads none of their rows.
 */
export function listConversationsInWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  of: ItemsOfTheRead = 'every',
): Conversation[] {
  // A draft Email… made still unsent is said only where it is so (issue 1708),
  // so a row without one reads as it did before; while it is, Open goes to the
  // draft where its link is kept (issue 1720), a row from before it linking the
  // conversation. A draft with Claude's fingerprint is said to be Claude's (issue 1732).
  const rows = conversationsInWorkspace(db, tenantId, workspaceId, of).all();
  // The email a replacing draft has paused is not drawn while the draft is unsent: the Item follows the new one (issue 2072).
  const paused = new Set(
    rows.flatMap((row) => {
      const replaces = statusBeforeDraftIn(row.statusBeforeDraft)?.replaces;
      return replaces ? [`${row.itemId}\u0000${replaces.connectorId}\u0000${replaces.conversationId}`] : [];
    }),
  );
  return rows
    .filter((row) => !paused.has(`${row.itemId}\u0000${row.source}\u0000${row.conversationId}`))
    .map(({ statusBeforeDraft, draftLink, claudeDraftDigest, ...conversation }) =>
      statusBeforeDraft === null
        ? conversation
        : {
            ...conversation,
            link: draftLink ?? conversation.link,
            draftStarted: true,
            ...(claudeDraftDigest !== null ? { claudeDrafted: true } : {}),
          },
    );
}

/** The statement `listConversationsInWorkspace` runs, apart, so its plan can be read (conversations-in-the-workspace-read.test.ts). */
export function conversationsInWorkspace(db: AccountDb, tenantId: string, workspaceId: string, of: ItemsOfTheRead) {
  return db
    .select({
      itemId: itemConversations.itemId,
      source: itemConversations.connectorId,
      conversationId: itemConversations.conversationId,
      link: itemConversations.link,
      lastBy: itemConversations.lastBy,
      lastFrom: itemConversations.lastFrom,
      lastAt: itemConversations.lastAt,
      lastExcerpt: itemConversations.lastExcerpt,
      messageCount: itemConversations.messageCount,
      startedAt: itemConversations.startedAt,
      withWhom: itemConversations.withWhom,
      statusBeforeDraft: itemConversations.statusBeforeDraft,
      draftLink: itemConversations.draftLink,
      claudeDraftDigest: itemConversations.claudeDraftDigest,
    })
    .from(items)
    .innerJoin(itemConversations, eq(itemConversations.itemId, items.id))
    .where(
      and(
        eq(items.tenantId, tenantId),
        eq(itemConversations.tenantId, tenantId),
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        isNull(items.deletedAt),
        itemsOfTheRead(of),
      ),
    )
    .orderBy(asc(itemConversations.itemId), asc(itemConversations.lastAt));
}

/**
 * What the attachment download route reads (`apps/api/src/http/app.ts`): the
 * one attachment by its id, alongside `r2Key` (never sent to a client) and
 * server-internal enough that this has no wire schema of its own.
 *
 * Excludes an attachment of a deleted item - the same exclusion the
 * workspace read above now carries too - the download route's own test case
 * (issue 441): "an attachment id that doesn't exist, or belongs to a deleted
 * item - a 404, not a 500."
 */
export function getAttachmentForDownload(
  db: AccountDb,
  tenantId: string,
  attachmentId: string,
): AttachmentForDownload | null {
  return (
    db
      .select({
        id: attachments.id,
        itemId: attachments.itemId,
        r2Key: attachments.r2Key,
        filename: attachments.filename,
        contentType: attachments.contentType,
      })
      .from(attachments)
      .innerJoin(items, eq(attachments.itemId, items.id))
      .where(
        and(
          eq(attachments.tenantId, tenantId),
          eq(attachments.id, attachmentId),
          isNull(items.deletedAt),
        ),
      )
      .get() ?? null
  );
}

/**
 * Every file on one Item, oldest first - what an agent's message links
 * ("Send an item's attachments along when an agent starts", issue 573).
 */
export function listAttachmentsOfItem(
  db: AccountDb,
  tenantId: string,
  itemId: string,
): { id: string; filename: string; contentType: string }[] {
  return db
    .select({ id: attachments.id, filename: attachments.filename, contentType: attachments.contentType })
    .from(attachments)
    .where(and(eq(attachments.tenantId, tenantId), eq(attachments.itemId, itemId)))
    .orderBy(asc(attachments.createdAt), asc(attachments.id))
    .all();
}

/** An attachment's row whole, as `AttachmentRow` holds it. */
const attachmentRowColumns = {
  id: attachments.id,
  tenantId: attachments.tenantId,
  itemId: attachments.itemId,
  r2Key: attachments.r2Key,
  filename: attachments.filename,
  size: attachments.size,
  contentType: attachments.contentType,
  createdAt: attachments.createdAt,
};

/**
 * The files on these Items, oldest first on each, for the one page of Items a
 * `find_items` reply carries and for nothing else ("Give attachment links with
 * found items, over MCP", issue 1244). Names and ids only: no contents.
 */
export function attachmentsOfItems(
  db: AccountDb,
  tenantId: string,
  itemIds: readonly string[],
): { itemId: string; id: string; filename: string }[] {
  if (itemIds.length === 0) return [];
  return db
    .select({ itemId: attachments.itemId, id: attachments.id, filename: attachments.filename })
    .from(attachments)
    .where(and(eq(attachments.tenantId, tenantId), inArray(attachments.itemId, [...itemIds])))
    .orderBy(asc(attachments.createdAt), asc(attachments.id))
    .all();
}

/**
 * One attachment by its id, whole - what `add_attachment` reads to tell a
 * genuine retry (the same file, replayed) from a different upload that
 * happens to reuse the id ("Attach a file to an item", issue 441).
 */
export function getAttachment(db: AccountDb, tenantId: string, attachmentId: string): AttachmentRow | null {
  return (
    db
      .select(attachmentRowColumns)
      .from(attachments)
      .where(and(eq(attachments.tenantId, tenantId), eq(attachments.id, attachmentId)))
      .get() ?? null
  );
}

/**
 * Every filing in one workspace: which items are on which of its panels, and
 * where each sits ("Panels hold the items filed into them, and the Inbox holds
 * the rest", issue 36).
 *
 * **Filings of deleted panels and deleted dashboards are left out**, which is
 * what puts an item back in the Inbox when the last panel holding it goes. The
 * rows stay - a panel is tombstoned, so its filings still point at something
 * real - and the join is what stops them being read. That is the same shape
 * `listPanelsInWorkspace` has, and reading them the same way is what keeps the
 * two answers agreeing about which panels exist.
 *
 * The item is joined too, and on its workspace: a panel names its dashboard,
 * never a workspace, so without it a filing of another workspace's item onto
 * this workspace's panel would be read here.
 */
export function listFilingsInWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  /**
   * Whose filings: `finished` is what a Workspace's finished Items are read
   * with, dismissed ones' left out ("Fetch a Workspace's finished Items the
   * first time All items opens", issue 1434); `finishedAfter` is the
   * Workspace's own read, which keeps a dismissed open Item's, since a Panel's
   * order is checked against it (`listFilingsOnPanelOutOfTheRead`; "Open a
   * Workspace without its finished Items", issue 1435).
   */
  of: ItemsOfTheRead = 'every',
): Filing[] {
  return filingsOfTheRead(db, tenantId, workspaceId, of).all();
}

/**
 * `listFilingsInWorkspace`'s query: what is filed on a live Panel is read from
 * `panel_items` ("Brainstorming: a Panel is an Item nobody can open", issue
 * 1846). Driven from the Items of the read, by `panel_items_tenant_item`, so a
 * Panel's finished Items cost the read nothing.
 */
export function filingsOfTheRead(db: AccountDb, tenantId: string, workspaceId: string, of: ItemsOfTheRead) {
  return db
    .select({ panelId: panelItems.panelId, itemId: panelItems.itemId, position: panelItems.position })
    .from(items)
    // A cross join keeps SQLite to this order: the Items read first, then the filings of each.
    .crossJoin(panelItems)
    .innerJoin(panels, eq(panelItems.panelId, panels.id))
    .innerJoin(dashboards, eq(panels.dashboardId, dashboards.id))
    .where(
      and(
        eq(panelItems.tenantId, items.tenantId),
        eq(panelItems.itemId, items.id),
        eq(items.tenantId, tenantId),
        eq(items.workspaceId, workspaceId),
        eq(dashboards.workspaceId, workspaceId),
        panelIsLive(),
        isNull(dashboards.deletedAt),
        itemsOfTheRead(of),
      ),
    )
    // The id breaks a tie as `byPlaceOnPanel` (@cockpit/shared) does: an Item
    // reopened after its day can share a position ("Open a Workspace without
    // its finished Items", issue 1435).
    .orderBy(asc(panelItems.position), asc(panelItems.itemId));
}

/** The live rows holding an Item, joined on the Item they hold. */
function heldBy(itemId: Column, tenantId: Column) {
  return and(eq(itemChildren.tenantId, tenantId), eq(itemChildren.childId, itemId), isNull(itemChildren.deletedAt));
}

/**
 * The Items of the read held by another Item of this Workspace, which is not
 * dismissed ("Brainstorming: an Item can't hold other Items", issue 1825):
 * what a parent unfolds to, and what keeps a child out of the Inbox. Only the
 * Items read, so a parent's finished children cost nothing; its counts say how
 * many it holds.
 */
export function listChildRowsInWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  of: ItemsOfTheRead = 'every',
): ChildRow[] {
  return childRowsOfTheRead(db, tenantId, workspaceId, of).all();
}

/** `listChildRowsInWorkspace`'s query, driven from the Items read as `filingsOfTheRead` is. */
export function childRowsOfTheRead(db: AccountDb, tenantId: string, workspaceId: string, of: ItemsOfTheRead) {
  const parent = alias(items, 'parent');
  return db
    .select({ parentId: itemChildren.parentId, childId: itemChildren.childId, position: itemChildren.position })
    .from(items)
    .crossJoin(itemChildren)
    .innerJoin(parent, eq(parent.id, itemChildren.parentId))
    .where(
      and(
        heldBy(items.id, items.tenantId),
        eq(items.tenantId, tenantId),
        eq(items.workspaceId, workspaceId),
        // A dismissed child is in no read and no count, so it has no row to send.
        isNull(items.deletedAt),
        eq(parent.workspaceId, workspaceId),
        isNull(parent.deletedAt),
        itemsOfTheRead(of),
      ),
    )
    .orderBy(asc(itemChildren.position), asc(itemChildren.childId));
}

/**
 * The items filed on one panel, in order — what an order sent with a move is
 * checked against, so that an order which no longer names the panel's items is
 * refused rather than quietly written.
 *
 * Deleted panels are not filtered here: the caller has already established
 * which panel this is, and a deleted one has no filings to compare against
 * anyway. Each carries when it landed there, which the rewrite keeps.
 */
export function listFilingsOnPanel(db: AccountDb, tenantId: string, panelId: string): HeldFiling[] {
  return db
    .select({
      panelId: panelItems.panelId,
      itemId: panelItems.itemId,
      position: panelItems.position,
      filedAt: panelItems.filedAt,
    })
    .from(panelItems)
    .where(and(eq(panelItems.tenantId, tenantId), eq(panelItems.panelId, panelId)))
    .orderBy(asc(panelItems.position), asc(panelItems.itemId))
    .all();
}

/**
 * The filings on one Panel whose Item the Workspace's read leaves out, finished
 * at or before `finishedAfter`, whole rows ("Open a Workspace without its
 * finished Items", issue 1435): what an order may leave out, and what is then
 * written back as it was, at its own position, so the Item is still where it
 * was filed should it be reopened.
 */
export function listFilingsOnPanelOutOfTheRead(
  db: AccountDb,
  tenantId: string,
  panelId: string,
  finishedAfter: string,
): FilingRow[] {
  return db
    .select({
      tenantId: panelItems.tenantId,
      panelId: panelItems.panelId,
      itemId: panelItems.itemId,
      position: panelItems.position,
      createdAt: panelItems.createdAt,
      filedAt: panelItems.filedAt,
    })
    .from(panelItems)
    .innerJoin(items, eq(panelItems.itemId, items.id))
    .where(
      and(
        eq(panelItems.tenantId, tenantId),
        eq(panelItems.panelId, panelId),
        eq(items.tenantId, tenantId),
        lte(items.completedAt, finishedAfter),
      ),
    )
    .orderBy(asc(panelItems.position), asc(panelItems.itemId))
    .all();
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The filings a person made in the 7 days before `now` whose Item is not dismissed, by the stamp's index: the most-used read's first half. */
export function filingsLandedThisWeek(db: AccountDb, tenantId: string, now: Date) {
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  return db
    .select({ panelId: panelItems.panelId, filedAt: panelItems.filedAt, workspaceId: items.workspaceId })
    .from(panelItems)
    .innerJoin(items, eq(panelItems.itemId, items.id))
    .where(and(eq(panelItems.tenantId, tenantId), gt(panelItems.filedAt, weekAgo), isNull(items.deletedAt)));
}

/**
 * The Panels a person filed Items on in the last 7 days, with how many landed
 * in the last 24 hours and the last 7 days, as of `now` ("Capture: offer
 * today's and this week's most-used Panels…", issue 1743). Counted from the
 * rows still there, so an Item moved off a Panel counts there no more; a
 * dismissed Item does not count, a finished one does. Only live Panels of live
 * Dashboards and Workspaces come back.
 *
 * **Two reads, counted here rather than grouped in SQL**: the week's rows by
 * `panel_items_tenant_filed`, a range on `filed_at`, then every live Panel's
 * names. Grouped by Panel in one statement, the planner walks every filing by
 * `panel_items_tenant_panel` instead, however old.
 */
export function listMostUsedPanels(db: AccountDb, tenantId: string, now: Date): MostUsedPanel[] {
  const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
  const landed = filingsLandedThisWeek(db, tenantId, now).all();
  if (landed.length === 0) return [];
  const named = new Map(
    db
      .select({
        panelId: panels.id,
        panelName: panels.name,
        dashboardName: dashboards.name,
        workspaceId: dashboards.workspaceId,
      })
      .from(panels)
      .innerJoin(dashboards, eq(panels.dashboardId, dashboards.id))
      .innerJoin(workspaces, eq(dashboards.workspaceId, workspaces.id))
      .where(and(eq(panels.tenantId, tenantId), panelIsLive(), isNull(dashboards.deletedAt), live(tenantId)))
      .all()
      .map((panel) => [panel.panelId, panel]),
  );
  const counted = new Map<string, MostUsedPanel>();
  for (const row of landed) {
    const panel = named.get(row.panelId);
    // An Item of another Workspace is not drawn on the Panel, as the Workspace's read leaves it out.
    if (!panel || row.filedAt === null || row.workspaceId !== panel.workspaceId) continue;
    const entry = counted.get(row.panelId) ?? { ...panel, lastDay: 0, lastWeek: 0, lastFiledAt: row.filedAt };
    entry.lastWeek += 1;
    if (row.filedAt > dayAgo) entry.lastDay += 1;
    if (row.filedAt > entry.lastFiledAt) entry.lastFiledAt = row.filedAt;
    counted.set(row.panelId, entry);
  }
  return [...counted.values()];
}

/**
 * The most `DECISION_HISTORY_LIMIT` recent settled decisions for one
 * workspace whose chosen Panel still exists, oldest first - what a routing
 * proposal reads, with no retrieval step (`docs/routing-learning.md`, "What
 * the model reads").
 *
 * Two joins to `panels`, aliased apart: the proposed Panel and the chosen one
 * are two different rows of the same table, sometimes the same row (an
 * accept) and sometimes not (an override). The proposed side still resolves
 * even for a Panel since tombstoned - `decision_history` references `panels`
 * rather than copying its name at write time (schema.ts) - but the chosen
 * side is filtered live, both the Panel and its Dashboard: a decision against
 * a Panel that has since been deleted, directly or by its Dashboard going
 * with it (`delete_dashboard` tombstones the Dashboard alone and leaves its
 * Panels' own `deletedAt` untouched - `isItemFiled`
 * and `listPanelsInWorkspace` above all join `dashboards` for the same
 * reason), is excluded outright, however recent - which is what ties a
 * proposal's relevance to a project you are still working: delete its Panel,
 * or the Dashboard it sits on, and its influence on future proposals goes
 * with it ("Cap the routing prompt to the last 50 decisions on panels that
 * still exist, and drop the correction override", issue 450).
 *
 * **A decision filed onto a Panel flagged Never propose is left out** too,
 * read at proposal time rather than marked when filed, so clearing the flag
 * puts its past filings back ("Keep a Panel out of proposals with Never
 * propose", issue 848). Each decision names one chosen Panel, so an Item also
 * filed onto an ordinary Panel keeps that decision.
 *
 * **A dismissed Item's entry is left out**, unlike a tombstoned Panel's -
 * `items.deletedAt` is the one dismissal a person actually asked for
 * (`set_dismissed`), and its whole point is that the note stops being acted
 * on; a decision history that went on handing its captured text to every
 * future classification call would not have honoured that.
 *
 * **Capped in the query, by count** - unlike the text-learning prompt's own
 * corrections and what stood, each bounded by date instead ("Cap the
 * text-learning prompt to the last 30 days, and drop rules and pinned
 * examples as inputs", issue 451; `store.ts`'s `textLearningContext`), since
 * a Panel still existing is what routing keys staleness off and writing
 * style has no panel or project of its own to. Ordered by `decidedAt`
 * descending to take the most recent `DECISION_HISTORY_LIMIT` and then
 * reversed, so the query does the narrowing and the caller still gets oldest
 * first.
 */
const DECISION_HISTORY_LIMIT = 50;

export function decisionHistoryForWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
): DecisionHistoryEntry[] {
  const proposedPanels = alias(panels, 'proposed_panels');
  const chosenPanels = alias(panels, 'chosen_panels');
  return db
    .select({
      capturedMessage: items.capturedMessage,
      itemTitle: items.title,
      // Ids as well as names: two Panels of one Workspace can share a
      // display name (`panels_dashboard_live_folded_name` is unique only
      // within one *dashboard*, schema.ts), so accept-vs-override has to be
      // decided by id - names are for rendering, never for comparing.
      proposedPanelId: decisionHistory.proposedPanelId,
      proposedPanelName: proposedPanels.name,
      proposedPanelReason: decisionHistory.proposedPanelReason,
      chosenPanelId: decisionHistory.chosenPanelId,
      chosenPanelName: chosenPanels.name,
      decidedAt: decisionHistory.decidedAt,
    })
    .from(decisionHistory)
    .innerJoin(items, eq(decisionHistory.itemId, items.id))
    .innerJoin(chosenPanels, eq(decisionHistory.chosenPanelId, chosenPanels.id))
    .innerJoin(dashboards, eq(chosenPanels.dashboardId, dashboards.id))
    .leftJoin(proposedPanels, eq(decisionHistory.proposedPanelId, proposedPanels.id))
    .where(
      and(
        eq(decisionHistory.tenantId, tenantId),
        eq(decisionHistory.workspaceId, workspaceId),
        isNull(items.deletedAt),
        panelIsLive(chosenPanels),
        isNull(dashboards.deletedAt),
        // Filings onto a Panel flagged Never propose are not learned from,
        // read now so clearing the flag puts them back (issue 848).
        eq(chosenPanels.neverPropose, false),
      ),
    )
    // `id` breaks a tie in `decidedAt` deterministically rather than leaving
    // which side of the cap a tied row lands on to the query planner. Not a
    // finer-grained clock - `id` is the writing command's own uuidv7
    // (`ids.ts`),
    // whose bytes past the millisecond timestamp are random - so a tie is
    // resolved consistently for a given stored dataset, not by which of the
    // two was truly written first.
    .orderBy(desc(decisionHistory.decidedAt), desc(decisionHistory.id))
    .limit(DECISION_HISTORY_LIMIT)
    .all()
    .reverse();
}

/** Ids cut into groups a query may name: a Durable Object's SQLite takes 100 bound values, and the tenant is one. */
function inGroups(ids: readonly string[]): string[][] {
  const groups: string[][] = [];
  for (let from = 0; from < ids.length; from += IDS_PER_QUERY) groups.push(ids.slice(from, from + IDS_PER_QUERY));
  return groups;
}

/**
 * The most `RECENTLY_CAPTURED_LIMIT` recently captured notes in one
 * workspace that are filed nowhere yet, most recent first - a signal
 * separate from settled history, read for the same call ("What has been
 * captured lately and not yet filed is an input too", issue 299): what
 * somebody is writing about, before any of it is filed.
 *
 * `excludeItemId` leaves out the note this call is itself proposing for - it
 * is not "another" note yet. Bounded rather than open-ended, so the call this
 * feeds stays the same size whatever the Inbox holds (architecture, "No
 * statement's parameter count grows with the data" - the same principle,
 * even though this is a plain SELECT and not an IN list).
 */
const RECENTLY_CAPTURED_LIMIT = 20;

/** How many of an account's latest time zones a capture without a readable one of its own may fall back through. */
const RECENT_TIME_ZONES_LIMIT = 5;

/**
 * The distinct time zones this account's captures carried, the most recently
 * captured in first, and none where none did ("Read a due date you say when
 * you capture, on your own calendar", issue 1077) - the calendars a capture
 * without a readable zone of its own is read on, the first the runtime can
 * read winning, so a zone only the browser knows never hides one before it.
 * Most recent by the instant it was captured, dismissed Items included, since
 * where somebody is is not a property of what they kept.
 */
export function recentCapturedTimeZones(db: AccountDb, tenantId: string): string[] {
  const latest = max(items.createdAt);
  return db
    .select({ timeZone: items.capturedTimeZone })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), isNotNull(items.capturedTimeZone)))
    .groupBy(items.capturedTimeZone)
    .orderBy(desc(latest))
    .limit(RECENT_TIME_ZONES_LIMIT)
    .all()
    .flatMap((row) => (row.timeZone === null ? [] : [row.timeZone]));
}

export function recentlyCapturedUnfiled(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  excludeItemId: string,
): string[] {
  return db
    .select({ capturedMessage: items.capturedMessage })
    .from(items)
    .where(
      and(
        eq(items.tenantId, tenantId),
        // The same Items this Workspace's Inbox itself draws (`listOpenItems`
        // above): its own, plus every Item still undecided between
        // Workspaces, which is shown in every Inbox at once ("Capture
        // something before you know which workspace it belongs to", issue
        // 165). The `or` stays inside the `and` for the same reason
        // `listOpenItems`'s own comment gives - hoisted out, it would surface
        // every tenant's undecided Items regardless of this Workspace.
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        ne(items.id, excludeItemId),
        isNull(items.completedAt),
        isNull(items.deletedAt),
        isNotNull(items.capturedMessage),
        noLiveParent(),
      ),
    )
    .orderBy(desc(items.createdAt))
    .limit(RECENTLY_CAPTURED_LIMIT)
    .all()
    .map((row) => row.capturedMessage!);
}

/**
 * Queues one rewrite attempt, "Pending" until `recordRewriteOutcome` below
 * settles it ("See the history of what Cockpit proposed for the Inbox's
 * items", issue 444).
 */
export function queueRewriteAttempt(db: InTheStore, attempt: QueuedRewriteAttempt): void {
  db.insert(rewriteHistory)
    .values({
      id: attempt.id,
      tenantId: attempt.tenantId,
      workspaceId: attempt.workspaceId,
      itemId: attempt.itemId,
      titleBefore: attempt.titleBefore,
      descriptionBefore: attempt.descriptionBefore,
      looksAt: attempt.looksAt,
      panelBeforeId: attempt.panelBeforeId,
      status: 'pending',
      attemptedAt: attempt.attemptedAt,
    })
    .run();
}

/**
 * Settles one queued attempt by its own id - a queue retry of the same
 * attempt calls this again with the same id, updating this one row rather
 * than adding another (issue 444).
 *
 * A no-op where the id names no row: the attempt went unrecorded (the
 * account left the register between queuing and this settling, an
 * administrative rarity `cleanUpACapturedNote` already declines rather than
 * retries for), and there is nothing here to update onto.
 */
export function recordRewriteOutcome(
  db: InTheStore,
  tenantId: string,
  attemptId: string,
  outcome: RewriteOutcome,
): void {
  if (outcome.onlyThePanel) {
    db.update(rewriteHistory)
      .set({
        status: outcome.status === 'rewritten' ? 'rewritten' : sql`${rewriteHistory.status}`,
        proposedPanelId: outcome.proposedPanelId ?? null,
        proposedPanelReason: outcome.proposedPanelReason ?? null,
      })
      .where(and(eq(rewriteHistory.tenantId, tenantId), eq(rewriteHistory.id, attemptId)))
      .run();
    return;
  }
  // Every field set whole, never conditionally: a retry that lands on a row
  // an earlier delivery already wrote `titleAfter`/etc onto (a success,
  // later redelivered and this time failing) must leave the row's own
  // status as the only thing describing it - a `failed` row still showing a
  // stale `titleAfter` from a previous delivery would read as a rewrite
  // that both happened and didn't (found in review).
  db.update(rewriteHistory)
    .set({
      // A delivery that changed nothing leaves a row that kept a priority or
      // a due date (below) a change still, or the field would stay set and
      // vanish from what Cockpit changed.
      status:
        outcome.status === 'left-as-is'
          ? sql`CASE WHEN ${rewriteHistory.prioritySet} IS NOT NULL OR ${rewriteHistory.dueDateSet} IS NOT NULL OR ${rewriteHistory.workspaceSet} IS NOT NULL OR ${rewriteHistory.panelsFiledOn} IS NOT NULL THEN 'rewritten' ELSE 'left-as-is' END`
          : outcome.status,
      message: outcome.message,
      titleAfter: outcome.titleAfter ?? null,
      descriptionAfter: outcome.descriptionAfter ?? null,
      proposedPanelId: outcome.proposedPanelId ?? null,
      proposedPanelReason: outcome.proposedPanelReason ?? null,
      // **The one field kept rather than set whole.** A priority an earlier
      // delivery set stays on the item, and a later delivery finds the field
      // holding a value and sets nothing - so the row keeps saying what this
      // attempt set, whatever a redelivery did ("Read a priority you say when
      // you capture", issue 1076).
      prioritySet: sql`coalesce(${outcome.prioritySet ?? null}, ${rewriteHistory.prioritySet})`,
      // Kept the same way, for the same reason ("Read a due date you say when
      // you capture, on your own calendar", issue 1077).
      dueDateSet: sql`coalesce(${outcome.dueDateSet ?? null}, ${rewriteHistory.dueDateSet})`,
      // And the Workspace it settled the item in ("Settle an Any workspace
      // capture in the workspace you name", issue 1078).
      workspaceSet: sql`coalesce(${outcome.workspaceSet ?? null}, ${rewriteHistory.workspaceSet})`,
      // And the Panels it filed the note on, by name ("List the panels a
      // capture was filed on in What Cockpit changed", issue 1117).
      panelsFiledOn: sql`coalesce(${outcome.panelsFiledOn?.length ? JSON.stringify(outcome.panelsFiledOn) : null}, ${rewriteHistory.panelsFiledOn})`,
    })
    .where(
      and(
        eq(rewriteHistory.tenantId, tenantId),
        eq(rewriteHistory.id, attemptId),
        ...(outcome.unlessRewritten ? [ne(rewriteHistory.status, 'rewritten')] : []),
      ),
    )
    .run();
}

/**
 * What Claude's tidies of one Item's description left, newest first: the words before and after of each that landed ("Split: the
 * new Items keep their fragments exactly as cut…", issue 2120). One Item's attempts through `rewrite_history_tenant_item_attempted`
 * and no more than `limit` of them, so Undo reads a handful of rows however long the account's history is.
 */
export function descriptionTidiesOf(
  db: InTheStore,
  tenantId: string,
  itemId: string,
  limit: number,
): { before: string | null; after: string | null }[] {
  return db
    .select({ before: rewriteHistory.descriptionBefore, after: rewriteHistory.descriptionAfter })
    .from(rewriteHistory)
    .where(
      and(
        eq(rewriteHistory.tenantId, tenantId),
        eq(rewriteHistory.itemId, itemId),
        eq(rewriteHistory.looksAt, 'description'),
        eq(rewriteHistory.status, 'rewritten'),
      ),
    )
    .orderBy(desc(rewriteHistory.attemptedAt))
    .limit(limit)
    .all();
}

/**
 * One rewrite of an Item's description by its row's id, with the words before and after and how it ended, or undefined where
 * no such row is the Item's: what Undo of a Merge whose tickbox asked for it reads ("Merge into an Item: a ticked rewrite is
 * skipped without a word…", issue 2161). By primary key, so one row.
 */
export function rewriteAttemptOf(
  db: InTheStore,
  tenantId: string,
  itemId: string,
  attemptId: string,
): { status: string; before: string | null; after: string | null } | undefined {
  return db
    .select({ status: rewriteHistory.status, before: rewriteHistory.descriptionBefore, after: rewriteHistory.descriptionAfter })
    .from(rewriteHistory)
    .where(and(eq(rewriteHistory.tenantId, tenantId), eq(rewriteHistory.id, attemptId), eq(rewriteHistory.itemId, itemId)))
    .get();
}

/**
 * Whether a rewrite of one Item's description is under way: a row looking at the description that nothing has settled, asked
 * after `since` ("Item form: a description can't be rewritten once words were added at its end…", issue 2160). Read through
 * `rewrite_history_tenant_item_attempted`, so one Item's newest rows and no scan; a row older than `since` is a job lost, which
 * would otherwise turn every later ask away.
 */
export function descriptionRewriteUnderWay(db: InTheStore, tenantId: string, itemId: string, since: string): boolean {
  return (
    db
      .select({ id: rewriteHistory.id })
      .from(rewriteHistory)
      .where(
        and(
          eq(rewriteHistory.tenantId, tenantId),
          eq(rewriteHistory.itemId, itemId),
          eq(rewriteHistory.looksAt, 'rewrite'),
          eq(rewriteHistory.status, 'pending'),
          gte(rewriteHistory.attemptedAt, since),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

/**
 * The suggested Panel a row started from and the one it settled on, each
 * joined whether or not it has since been deleted - a deleted one is named as
 * such rather than read as none ("Rename Rewrite history to Smart
 * refinements, and show each field's change", issue 614).
 */
const panelBefore = alias(panels, 'panel_before');
const panelAfter = alias(panels, 'panel_after');
const dashboardBefore = alias(dashboards, 'dashboard_before');
const dashboardAfter = alias(dashboards, 'dashboard_after');

/** The columns a rewrite-history row is read by. */
const rewriteHistoryColumns = {
  id: rewriteHistory.id,
  itemId: rewriteHistory.itemId,
  titleBefore: rewriteHistory.titleBefore,
  titleAfter: rewriteHistory.titleAfter,
  descriptionBefore: rewriteHistory.descriptionBefore,
  descriptionAfter: rewriteHistory.descriptionAfter,
  status: rewriteHistory.status,
  message: rewriteHistory.message,
  attemptedAt: rewriteHistory.attemptedAt,
  looksAt: rewriteHistory.looksAt,
  prioritySet: rewriteHistory.prioritySet,
  dueDateSet: rewriteHistory.dueDateSet,
  workspaceSet: rewriteHistory.workspaceSet,
  panelsFiledOn: rewriteHistory.panelsFiledOn,
  beforeId: panelBefore.id,
  beforeName: panelBefore.name,
  beforeDeletedAt: panelBefore.deletedAt,
  afterId: panelAfter.id,
  afterName: panelAfter.name,
  afterDeletedAt: panelAfter.deletedAt,
  beforeDashboardName: dashboardBefore.name,
  beforeDashboardDeletedAt: dashboardBefore.deletedAt,
  afterDashboardName: dashboardAfter.name,
  afterDashboardDeletedAt: dashboardAfter.deletedAt,
};

/** Named only while both the Panel and its Dashboard are live; otherwise it reads as a deleted Panel. */
function suggestedPanel(
  id: string | null,
  name: string | null,
  deletedAt: string | null,
  dashboardName: string | null,
  dashboardDeletedAt: string | null,
): SuggestedPanel | null {
  if (id === null) return null;
  const live = deletedAt === null && dashboardDeletedAt === null && dashboardName !== null;
  return { id, name: live ? name : null, dashboardName: live ? dashboardName : null };
}

/** The names a `panels_filed_on` column holds; none where it is empty or is not a JSON list of names. */
function namesIn(held: string | null): string[] {
  if (held === null) return [];
  try {
    return z.string().array().safeParse(JSON.parse(held)).data ?? [];
  } catch {
    return [];
  }
}

function asRewriteHistoryEntry(row: {
  id: string;
  itemId: string;
  titleBefore: string;
  titleAfter: string | null;
  descriptionBefore: string | null;
  descriptionAfter: string | null;
  status: string;
  message: string | null;
  attemptedAt: string;
  looksAt: string | null;
  prioritySet: string | null;
  dueDateSet: string | null;
  workspaceSet: string | null;
  panelsFiledOn: string | null;
  beforeId: string | null;
  beforeName: string | null;
  beforeDeletedAt: string | null;
  afterId: string | null;
  afterName: string | null;
  afterDeletedAt: string | null;
  beforeDashboardName: string | null;
  beforeDashboardDeletedAt: string | null;
  afterDashboardName: string | null;
  afterDashboardDeletedAt: string | null;
}): RewriteHistoryEntryRow {
  const after = suggestedPanel(
    row.afterId,
    row.afterName,
    row.afterDeletedAt,
    row.afterDashboardName,
    row.afterDashboardDeletedAt,
  );
  return {
    id: row.id,
    itemId: row.itemId,
    titleBefore: row.titleBefore,
    titleAfter: row.titleAfter,
    descriptionBefore: row.descriptionBefore,
    descriptionAfter: row.descriptionAfter,
    proposedPanelName: after?.name ?? null,
    status: row.status as RewriteAttemptStatus,
    message: row.message,
    attemptedAt: row.attemptedAt,
    // A value outside the set (no CHECK holds it to one) reads as never recorded.
    looksAt: refinementScopeSchema.safeParse(row.looksAt).data ?? null,
    suggestedPanelBefore: suggestedPanel(
      row.beforeId,
      row.beforeName,
      row.beforeDeletedAt,
      row.beforeDashboardName,
      row.beforeDashboardDeletedAt,
    ),
    suggestedPanelAfter: after,
    // A value outside the set reads as none, as `looksAt` above does.
    prioritySet: prioritySchema.safeParse(row.prioritySet).data ?? null,
    dueDateSet: z.iso.date().safeParse(row.dueDateSet).data ?? null,
    workspaceSet: row.workspaceSet,
    // Anything that is not a list of names reads as none, as `looksAt` above does.
    panelsFiledOn: namesIn(row.panelsFiledOn),
  };
}

/**
 * Every rewrite attempt for one Workspace's items, most recent first, capped
 * at `REWRITE_HISTORY_LIMIT` - the table opened from the Inbox's own menu
 * (issue 444). The same Workspace privacy boundary the Inbox itself already
 * enforces: an item still undecided between Workspaces is included, the same
 * way `recentlyCapturedUnfiled` above includes it.
 *
 * **Matched on the item's current `items.workspace_id`, not the attempt's own
 * frozen one.** An item moved to another Workspace since an attempt was
 * queued is visible where it lives now and nowhere else - the same rule
 * `unfiledItemsInWorkspace` and `recentlyCapturedUnfiled` above already read
 * off `items`, not off whichever row is being joined to it.
 *
 * **A dismissed or completed item's rows are left out**, the same rule
 * `recentlyCapturedUnfiled` above states for the same reason: an item gone
 * from the Inbox has nothing here to identify it by beyond its own id, and
 * without this a dead item's rows can crowd a live one out of the capped
 * result below (found in review).
 */
export function rewriteHistoryForWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
): RewriteHistoryEntryRow[] {
  return db
    .select(rewriteHistoryColumns)
    .from(rewriteHistory)
    .innerJoin(items, eq(rewriteHistory.itemId, items.id))
    .leftJoin(panelBefore, eq(rewriteHistory.panelBeforeId, panelBefore.id))
    .leftJoin(panelAfter, eq(rewriteHistory.proposedPanelId, panelAfter.id))
    .leftJoin(dashboardBefore, eq(panelBefore.dashboardId, dashboardBefore.id))
    .leftJoin(dashboardAfter, eq(panelAfter.dashboardId, dashboardAfter.id))
    .where(
      and(
        eq(rewriteHistory.tenantId, tenantId),
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        isNull(items.deletedAt),
        isNull(items.completedAt),
        // A rewrite asked for on an Item's form is that Item's own to read, and would crowd out what the Inbox's notes were proposed (issue 2160).
        or(isNull(rewriteHistory.looksAt), ne(rewriteHistory.looksAt, 'rewrite')),
      ),
    )
    .orderBy(desc(rewriteHistory.attemptedAt))
    .limit(REWRITE_HISTORY_LIMIT)
    .all()
    .map(asRewriteHistoryEntry);
}

/**
 * Every rewrite attempt for one item, most recent first, capped at
 * `REWRITE_HISTORY_LIMIT` for the same reason the workspace-wide read above
 * is - the table opened from that item's own menu (issue 444).
 */
export function rewriteHistoryForItem(db: AccountDb, tenantId: string, itemId: string): RewriteHistoryEntryRow[] {
  return db
    .select(rewriteHistoryColumns)
    .from(rewriteHistory)
    .leftJoin(panelBefore, eq(rewriteHistory.panelBeforeId, panelBefore.id))
    .leftJoin(panelAfter, eq(rewriteHistory.proposedPanelId, panelAfter.id))
    .leftJoin(dashboardBefore, eq(panelBefore.dashboardId, dashboardBefore.id))
    .leftJoin(dashboardAfter, eq(panelAfter.dashboardId, dashboardAfter.id))
    .where(and(eq(rewriteHistory.tenantId, tenantId), eq(rewriteHistory.itemId, itemId)))
    .orderBy(desc(rewriteHistory.attemptedAt))
    .limit(REWRITE_HISTORY_LIMIT)
    .all()
    .map(asRewriteHistoryEntry);
}

/**
 * Every correction this account has ever made, oldest first - what a title or
 * description proposal reads whole, with no retrieval step ("Learn how you
 * write from the titles you correct", issue 394). Read whole here, and
 * narrowed to the last 30 days by `textLearningContext` (`store.ts`) before a
 * proposal ever sees it ("Cap the text-learning prompt to the last 30 days,
 * and drop rules and pinned examples as inputs", issue 451) - unlike
 * `decisionHistoryForWorkspace` above, which caps in the query itself by
 * count ("Cap the routing prompt to the last 50 decisions on panels that
 * still exist, and drop the correction override", issue 450). Per account
 * rather than per Workspace, deliberately unlike that function (`docs/
 * text-learning.md`, "Scope: per account").
 *
 * **Carries `itemId`, unlike the columns a prompt actually renders.** It is
 * what `textLearningContext` (`store.ts`) derives its corrected-item set from
 * instead of a second query over this same table - one read, two answers.
 */
export function textCorrectionsForAccount(db: AccountDb, tenantId: string): TextCorrectionEntry[] {
  return db
    .select({
      itemId: textCorrections.itemId,
      capturedMessage: textCorrections.capturedMessage,
      proposedTitle: textCorrections.proposedTitle,
      proposedDescription: textCorrections.proposedDescription,
      settledTitle: textCorrections.settledTitle,
      settledDescription: textCorrections.settledDescription,
      recordedAt: textCorrections.recordedAt,
    })
    .from(textCorrections)
    .where(eq(textCorrections.tenantId, tenantId))
    .orderBy(asc(textCorrections.recordedAt))
    .all();
}

/**
 * Whether a `text_corrections` row already exists for this Item - what tells
 * `command-service.ts` apart "a later edit updates the row the true first
 * edit created" from "the true first edit itself recorded nothing" (clearing
 * a title, say), the one case its own `UPDATE ... WHERE` is a documented
 * no-op for (`domain/text-corrections.ts`, `textCorrectionFor`'s own comment
 * on "The proposal is frozen at your first edit"). Read only on that branch,
 * so a correction command's answer reflects a row it actually touched rather
 * than one `textCorrectionFor` merely found a difference to describe
 * ("Re-read the rest of the inbox the moment you fix a title", issue 399).
 */
export function textCorrectionExistsFor(db: AccountDb, tenantId: string, itemId: string): boolean {
  return (
    db
      .select({ itemId: textCorrections.itemId })
      .from(textCorrections)
      .where(and(eq(textCorrections.tenantId, tenantId), eq(textCorrections.itemId, itemId)))
      .get() !== undefined
  );
}

/**
 * Every Item this account has ever proposed texts for, with enough to tell
 * whether it has actually been acted on - what `deriveWhatStood`
 * (`domain/text-corrections.ts`) needs to tell what stood from what has not
 * been judged at all ("Learn how you write from the titles you correct",
 * issue 394).
 *
 * **Filtered to proposed Items in SQL**, unlike a plain "every open Item"
 * read: an Item nothing has ever proposed for is never judgeable, so there is
 * no reason to carry it across the Durable Object boundary only to be
 * filtered out a line later.
 *
 * **`actedOn` is filed, dismissed or completed - not `items.unseen`.** That
 * column names an unrelated, unbuilt feature (auto-routing that bypasses
 * Inbox review, `docs/functional-definition.md` §5.1) and nothing in this
 * codebase ever sets it, so it could never tell a fresh, unread proposal
 * apart from one this person has actually seen. Filed, dismissed or completed
 * are the closest things this product already records to "a person did
 * something with this row" - a dismissed Item is included here rather than
 * excluded, unlike `decisionHistoryForWorkspace`'s own exclusion of one,
 * because dismissing it is itself the act of having looked.
 */
export function judgeableItemsForAccount(db: AccountDb, tenantId: string): JudgeableItem[] {
  const filed = filedItemIds(db, tenantId);
  return db
    .select({
      id: items.id,
      title: items.title,
      textsProposedAt: items.textsProposedAt,
      textsSettledAt: items.textsSettledAt,
      completedAt: items.completedAt,
      deletedAt: items.deletedAt,
    })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), isNotNull(items.textsProposedAt)))
    .all()
    .map((row) => ({
      id: row.id,
      title: row.title,
      textsProposedAt: row.textsProposedAt,
      textsSettledAt: row.textsSettledAt,
      actedOn: filed.has(row.id) || row.completedAt !== null || row.deletedAt !== null,
    }));
}

/**
 * Every Item id filed on a live Panel or put inside a live Item, finished or
 * not ("Brainstorming: a Panel is an Item nobody can open", issue 1846): each
 * is something a person did with it, made once here for the whole account
 * instead of once per row.
 */
function filedItemIds(db: AccountDb, tenantId: string): Set<string> {
  const filed = db
    .selectDistinct({ itemId: panelItems.itemId })
    .from(panelItems)
    .innerJoin(panels, eq(panelItems.panelId, panels.id))
    .innerJoin(dashboards, eq(panels.dashboardId, dashboards.id))
    .where(and(eq(panelItems.tenantId, tenantId), panelIsLive(), isNull(dashboards.deletedAt)))
    .all();
  const inside = db
    .selectDistinct({ itemId: itemChildren.childId })
    .from(itemChildren)
    .innerJoin(items, eq(items.id, itemChildren.parentId))
    .where(and(eq(itemChildren.tenantId, tenantId), isNull(itemChildren.deletedAt), isNull(items.deletedAt)))
    .all();
  return new Set([...filed, ...inside].map((row) => row.itemId));
}

/**
 * How this account has the Item's form drawn ("Let the item's form dock to
 * the side of the screen instead of opening as a dialog", issue 481),
 * resolved to `DEFAULT_ITEM_FORM_PRESENTATION` for an account that has never
 * written one - every account's starting condition.
 */
export function getItemFormPresentation(db: AccountDb, tenantId: string): ItemFormPresentation {
  const row = db
    .select({ presentation: accountItemFormPresentation.presentation })
    .from(accountItemFormPresentation)
    .where(eq(accountItemFormPresentation.tenantId, tenantId))
    .get();
  return row?.presentation ?? DEFAULT_ITEM_FORM_PRESENTATION;
}

/**
 * Every guide the account has settled ("Getting started: nothing remembers
 * which tours an account has finished…", issue 2190), read through the primary
 * key and bounded by the fixed list of guides (`GUIDE_NAMES`). Ordered by name, so two reads of
 * the same rows answer the same list.
 */
export function listSettledGuides(db: AccountDb, tenantId: string): SettledGuide[] {
  return settledGuidesQuery(db, tenantId).all();
}

/** The read `listSettledGuides` makes, for its plan to be asked of. */
export function settledGuidesQuery(db: AccountDb, tenantId: string) {
  return db
    .select({ name: accountGuides.name, how: accountGuides.how, settledAt: accountGuides.settledAt })
    .from(accountGuides)
    .where(eq(accountGuides.tenantId, tenantId))
    .orderBy(asc(accountGuides.name));
}

/**
 * How many days *Wait for reply…* starts on for this account ("Choose in
 * Settings how many days to wait for a reply", issue 1465), resolved to
 * `FOLLOW_UP_DAYS`, 3, for an account that has never chosen.
 */
export function getFollowUpDays(db: AccountDb, tenantId: string): number {
  const row = db
    .select({ days: accountFollowUps.days })
    .from(accountFollowUps)
    .where(eq(accountFollowUps.tenantId, tenantId))
    .get();
  return row?.days ?? FOLLOW_UP_DAYS;
}

/**
 * How many days after today *Stop waiting* and their reply in a followed
 * conversation make an Item due ("Waiting for reply: ending a wait… leaves the
 * wrong due date", issue 1952): `REPLY_DAYS`, 1, where the account has not chosen.
 */
export function getReplyDays(db: AccountDb, tenantId: string): number {
  const row = db
    .select({ replyDays: accountFollowUps.replyDays })
    .from(accountFollowUps)
    .where(eq(accountFollowUps.tenantId, tenantId))
    .get();
  return row?.replyDays ?? REPLY_DAYS;
}

/**
 * The random part of the account's Email to Cockpit address, or null where it
 * holds none ("Get an Email to Cockpit address, and receive mail at it", issue
 * 1466).
 */
export function getEmailLocalPart(db: AccountDb, tenantId: string): string | null {
  const row = db
    .select({ localPart: accountEmailAddress.localPart })
    .from(accountEmailAddress)
    .where(eq(accountEmailAddress.tenantId, tenantId))
    .get();
  return row?.localPart ?? null;
}

/**
 * The store's half of the Inbox rule ("Brainstorming: a Panel is an Item nobody
 * can open", issue 1846), which `recentlyCapturedUnfiled` above and
 * `unfiledItemsInWorkspace` below both filter on: an Item filed on no live
 * Panel and inside no open Item, since no list draws a finished or dismissed
 * one ("An open Item inside only a finished Item shows in no list", issue
 * 1852). The browser's half is `itemsInTheInbox`
 * (@cockpit/shared). A Panel or Dashboard tombstoned since the filing leaves
 * its `panel_items` row untouched, which is what puts the Item back in the
 * Inbox, so the Panel and its Dashboard are joined live.
 */
function noLiveParent() {
  return withNoLiveParent(items.tenantId, items.id);
}

/**
 * `noLiveParent` for any Item column: also what decides whether an Item may be
 * placed on a whiteboard, and whether a change leaves an Item with cards in the
 * Inbox ("Brainstorming: give every Dashboard a whiteboard of its own", issue
 * 1829, `board.ts`), so the Inbox has one rule in the store. The whiteboard
 * passes `finishedParentHolds`: there a finished parent is still a place, since
 * finishing it is no filing change and its children keep their cards.
 */
export function withNoLiveParent(tenantId: SQLWrapper | string, itemId: SQLWrapper | string, { finishedParentHolds = false } = {}) {
  return sql`NOT EXISTS (SELECT 1 FROM panel_items f JOIN panels p ON p.id = f.panel_id JOIN dashboards d ON d.id = p.dashboard_id
                          WHERE f.tenant_id = ${tenantId} AND f.item_id = ${itemId}
                            AND ${panelIsLive({ deletedAt: sql.raw('p.deleted_at'), kind: sql.raw('p.kind') })} AND d.deleted_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM item_children c JOIN items p ON p.id = c.parent_id
                          WHERE c.tenant_id = ${tenantId} AND c.child_id = ${itemId}
                            AND c.deleted_at IS NULL AND p.deleted_at IS NULL
                            AND ${finishedParentHolds ? sql`1 = 1` : sql`p.completed_at IS NULL`})`;
}

/** Whether an Item is in the Inbox: on no live Panel and inside no open Item. */
export function isInTheInbox(db: AccountDb, tenantId: string, itemId: string): boolean {
  return (db.get<{ inbox: number }>(sql`SELECT (${withNoLiveParent(tenantId, itemId)}) AS inbox`)?.inbox ?? 1) === 1;
}

/**
 * Every item in one workspace's Inbox that has a captured note - the rest of
 * the inbox a settled filing re-proposes ("Re-propose the rest of the inbox
 * the moment you file one", issue 300). The same predicate
 * `recentlyCapturedUnfiled` above filters on, without its exclusion or its
 * limit: this call *is* the list to reclassify, not context for classifying
 * one more note.
 *
 * `workspaceId` carried per row, not assumed to be the workspace this refresh
 * was triggered from: an item still undecided between workspaces keeps
 * whatever workspace it was captured into ("Capture something before you know
 * which workspace it belongs to", issue 165) until it is filed, and that is
 * the workspace its own classification reads panels and history from -
 * exactly what `cleanUpACapturedNote` already does per note, which this
 * mirrors rather than substituting the triggering workspace for.
 */
export function unfiledItemsInWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
): UnfiledCandidate[] {
  return db
    .select({
      id: items.id,
      workspaceId: items.workspaceId,
      capturedMessage: items.capturedMessage,
      title: items.title,
      description: items.description,
      filingSuggestions: items.filingSuggestions,
    })
    .from(items)
    .where(
      and(
        eq(items.tenantId, tenantId),
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        isNull(items.completedAt),
        isNull(items.deletedAt),
        isNotNull(items.capturedMessage),
        noLiveParent(),
      ),
    )
    .orderBy(desc(items.createdAt))
    .all()
    .map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      capturedMessage: row.capturedMessage!,
      title: row.title,
      description: row.description,
      filingSuggestions: row.filingSuggestions,
    }));
}

/**
 * What a suggestion call reads beside a waiting note, in one read ("Inbox
 * filing suggestions: the suggestion ignores where similar notes sit and what
 * Panels hold", issue 2128):
 *
 * - the Workspace's Panels that take Items and are not flagged Never propose,
 *   each with its Dashboard, the category headings it shows and the titles of
 *   the `NOTES_SHOWN_PER_PANEL` notes placed on it most recently;
 * - the `SIMILAR_NOTES_SHOWN` notes most like this one among the
 *   `NOTES_COMPARED` placed most recently on those Panels, finished ones
 *   included, each with the Panels it sits on, and the lookup's ranking worked
 *   out from them (`lookupRanking`);
 * - for the note's addresses and their company parts, the Panels where notes
 *   sharing them sit, among those same placed notes and the notes inside them
 *   (`whereAddressesSitAmong`, issue 2168);
 * - the `OPEN_ITEMS_READ` open Items of the Workspace nearest the note in
 *   meaning, nearest first.
 *
 * **Bounded by what Claude is sent and by `NOTES_COMPARED`, not by the
 * account**, except the placements read to find the newest, which grow with
 * the Workspace's Panels and are sorted in memory. The note itself and the
 * Items inside it are left out of both comparisons. With no meaning for the
 * note there are no similar notes and no ranking, and the forty most recently
 * changed open Items come instead (`nearestOpenItems`).
 *
 * `panels` is empty where the Workspace has gone, as `panelsThatTakeItems`
 * answers `missing` for it and its caller reads as none.
 *
 * **When a note was placed** is when a person's filing put it there
 * (`filed_at`), or where the row has none (a source's filing, a row older than
 * the column) the first filing record naming that Panel, else when the Item
 * was made: never the row's own `created_at`, which every filing onto the
 * Panel rewrites.
 *
 * **Where `asOf` names a moment, where every Item sat is rebuilt from the
 * command log up to it** (`placementAsOf`), with the time each landed, for
 * everything above that reads placement, so a note moved since does not count
 * where it sits now; only Panels made by then are offered. The live read, with
 * none, reads the rows.
 */
export function filingContextFor(
  db: AccountDb,
  tenantId: string,
  note: { id: string; workspaceId: string },
  model: string,
  asOf?: string,
): {
  panels: { id: string; name: string; dashboard: string; categories: string[]; holds: string[] }[];
  similar: { title: string; panelIds: string[] }[];
  lookup: LookupVote[];
  addresses: AddressSeen[];
  companies: CompanySeen[];
  items: { id: string; title: string; description: string | null; panelName: string | null; fromSource: boolean }[];
} {
  const madeBy =
    asOf === undefined
      ? null
      : new Set(db.all<{ id: string }>(sql`SELECT id FROM panels WHERE tenant_id = ${tenantId} AND created_at <= ${asOf}`).map((row) => row.id));
  const taking = getWorkspace(db, tenantId, note.workspaceId)
    ? listPanelsInWorkspace(db, tenantId, note.workspaceId).filter((panel) => panelTakesItems(panel) && !panel.neverPropose && (madeBy === null || madeBy.has(panel.id)))
    : [];
  // Where every Item sat at the moment, rebuilt from the command log, where a replay names one: today's rows would count a note moved since.
  const then = asOf === undefined ? null : placementAsOf(db, tenantId, asOf);
  const headedThen = new Map<string, Map<string, number>>();
  if (then !== null) {
    const categoryOf = new Map(
      db
        .all<{ id: string; category: string }>(
          // Dismissed only before the moment is gone from it: one dismissed after still sat there.
          sql`SELECT id, category FROM items WHERE tenant_id = ${tenantId} AND (deleted_at IS NULL OR deleted_at > ${asOf!}) AND category IS NOT NULL AND id <> ${note.id}`,
        )
        .map((row) => [row.id, row.category]),
    );
    for (const [itemId, sitting] of then) {
      const category = categoryOf.get(itemId);
      if (category === undefined) continue;
      for (const panelId of sitting.keys()) {
        const counts = headedThen.get(panelId) ?? headedThen.set(panelId, new Map()).get(panelId)!;
        counts.set(category, (counts.get(category) ?? 0) + 1);
      }
    }
  }
  const headings = new Map<string, string[]>();
  for (const panel of taking.filter(showsCategories)) {
    if (then !== null) {
      // Most notes first, then by heading, as the live read sorts them.
      const counted = [...(headedThen.get(panel.id) ?? [])].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      headings.set(panel.id, counted.slice(0, CATEGORIES_LISTED_PER_PANEL).map(([category]) => category));
      continue;
    }
    const rows = db.all<{ category: string }>(
      sql`SELECT i.category AS category FROM panel_items f JOIN items i ON i.id = f.item_id AND i.tenant_id = f.tenant_id
          WHERE f.tenant_id = ${tenantId} AND f.panel_id = ${panel.id} AND i.deleted_at IS NULL AND i.category IS NOT NULL
            AND i.id <> ${note.id}
          GROUP BY i.category ORDER BY count(*) DESC, i.category LIMIT ${CATEGORIES_LISTED_PER_PANEL}`,
    );
    headings.set(panel.id, rows.map((row) => row.category));
  }

  const inside = new Set(
    db
      .all<{ id: string }>(
        sql`WITH RECURSIVE down(id) AS (
               SELECT child_id FROM item_children WHERE tenant_id = ${tenantId} AND parent_id = ${note.id} AND deleted_at IS NULL
               UNION
               SELECT c.child_id FROM item_children c JOIN down ON c.parent_id = down.id
                WHERE c.tenant_id = ${tenantId} AND c.deleted_at IS NULL)
             SELECT id FROM down`,
      )
      .map((row) => row.id),
  );
  const open = db
    .select({
      id: items.id,
      title: items.title,
      description: items.description,
      source: effectiveSource,
      updatedAt: items.updatedAt,
      reading: itemMeanings.reading,
    })
    .from(items)
    .leftJoin(itemMeanings, and(eq(itemMeanings.itemId, items.id), eq(itemMeanings.tenantId, tenantId), eq(itemMeanings.model, model)))
    .where(
      and(
        eq(items.tenantId, tenantId),
        eq(items.workspaceId, note.workspaceId),
        ne(items.id, note.id),
        // Open now, or - where a replay names the moment - open then: made by it and not finished or dismissed by it.
        ...(asOf === undefined
          ? [isNull(items.completedAt), isNull(items.deletedAt)]
          : [lte(items.createdAt, asOf), or(isNull(items.completedAt), gt(items.completedAt, asOf)), or(isNull(items.deletedAt), gt(items.deletedAt, asOf))]),
      ),
    )
    .all()
    .filter((row) => !inside.has(row.id));
  const noteReading = db
    .select({ reading: itemMeanings.reading })
    .from(itemMeanings)
    .where(and(eq(itemMeanings.tenantId, tenantId), eq(itemMeanings.itemId, note.id), eq(itemMeanings.model, model)))
    .get()?.reading;
  const nearest = nearestOpenItems(noteReading ?? null, open.map((row) => ({ ...row, reading: row.reading ?? null })));

  const places = new Map<string, string>();
  if (then !== null) {
    // The Panel each sat on last at the moment, among those a Panel still shows.
    const shown = new Map(
      db
        .all<{ id: string; name: string }>(
          sql`SELECT p.id AS id, p.name AS name FROM panels p JOIN dashboards d ON d.id = p.dashboard_id
              WHERE p.tenant_id = ${tenantId} AND p.deleted_at IS NULL AND p.kind <> 'text' AND d.deleted_at IS NULL`,
        )
        .map((row) => [row.id, row.name]),
    );
    for (const one of nearest) {
      const sat = panelsItSat(then, one.id).find((panelId) => shown.has(panelId));
      if (sat !== undefined) places.set(one.id, shown.get(sat)!);
    }
  } else if (nearest.length > 0) {
    const ids = sql.join(
      nearest.map((one) => sql`${one.id}`),
      sql`, `,
    );
    for (const row of db.all<{ item_id: string; name: string }>(
      sql`SELECT f.item_id AS item_id, p.name AS name FROM panel_items f JOIN panels p ON p.id = f.panel_id JOIN dashboards d ON d.id = p.dashboard_id
          WHERE f.tenant_id = ${tenantId} AND f.item_id IN (${ids}) AND p.deleted_at IS NULL AND p.kind <> 'text' AND d.deleted_at IS NULL
          ORDER BY f.created_at DESC`,
    )) {
      if (!places.has(row.item_id)) places.set(row.item_id, row.name);
    }
  }

  // Every note on an offered Panel, with when it landed there: the rows, or where a replay names a moment, the rebuilt placement.
  const offered = new Set(taking.map((panel) => panel.id));
  const placements: { itemId: string; panelId: string; since: string }[] = [];
  if (then !== null) {
    for (const [itemId, sitting] of then) for (const [panelId, landed] of sitting) if (offered.has(panelId)) placements.push({ itemId, panelId, since: landed.at });
  } else {
    // When it landed there, by a time no rewrite of the Panel's order resets: a person's filing's own time, else
    // the first filing record naming that Panel, else when the Item was made (a source's or recurring item's own filing).
    for (const ids of inGroups([...offered])) {
      placements.push(
        ...db
          .all<{ item_id: string; panel_id: string; since: string }>(
            sql`SELECT f.item_id AS item_id, f.panel_id AS panel_id,
                       coalesce(f.filed_at,
                                (SELECT min(r.decided_at) FROM (
                                   SELECT decided_at FROM filing_decisions d WHERE d.tenant_id = f.tenant_id AND d.item_id = f.item_id AND d.chosen_panel_id = f.panel_id
                                   UNION ALL
                                   SELECT decided_at FROM decision_history h WHERE h.tenant_id = f.tenant_id AND h.item_id = f.item_id AND h.chosen_panel_id = f.panel_id) r),
                                i.created_at) AS since
                  FROM panel_items f JOIN items i ON i.id = f.item_id AND i.tenant_id = f.tenant_id
                 WHERE f.tenant_id = ${tenantId} AND f.panel_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`,
          )
          .map((row) => ({ itemId: row.item_id, panelId: row.panel_id, since: row.since })),
      );
    }
  }
  const titles = new Map<string, string>();
  for (const ids of inGroups([...new Set(placements.map((one) => one.itemId))].filter((id) => id !== note.id && !inside.has(id)))) {
    for (const row of db
      .select({ id: items.id, title: items.title })
      .from(items)
      .where(
        and(
          eq(items.tenantId, tenantId),
          inArray(items.id, ids),
          // Dismissed is gone, finished is not; dismissed only after the moment still sat there then.
          asOf === undefined ? isNull(items.deletedAt) : or(isNull(items.deletedAt), gt(items.deletedAt, asOf)),
        ),
      )
      .all()) {
      titles.set(row.id, row.title);
    }
  }
  const placed = new Map<string, { id: string; sitsOn: { panelId: string; since: string }[]; latest: string }>();
  for (const one of placements) {
    if (!titles.has(one.itemId)) continue;
    const entry = placed.get(one.itemId) ?? placed.set(one.itemId, { id: one.itemId, sitsOn: [], latest: '' }).get(one.itemId)!;
    entry.sitsOn.push({ panelId: one.panelId, since: one.since });
    if (one.since > entry.latest) entry.latest = one.since;
  }
  const newestFirst = (a: { since: string; id: string }, b: { since: string; id: string }) => (a.since < b.since ? 1 : a.since > b.since ? -1 : a.id < b.id ? -1 : 1);
  const holds = new Map<string, string[]>();
  for (const panelId of offered) {
    const on = placements.filter((one) => one.panelId === panelId && titles.has(one.itemId)).map((one) => ({ id: one.itemId, since: one.since }));
    holds.set(
      panelId,
      on
        .sort(newestFirst)
        .slice(0, NOTES_SHOWN_PER_PANEL)
        .map((one) => titles.get(one.id)!),
    );
  }

  // The notes placed most recently: what the note's words are compared with, and whose addresses it is compared with.
  const compared = [...placed.values()]
    .map((one) => ({ ...one, since: one.latest }))
    .sort(newestFirst)
    .slice(0, NOTES_COMPARED);
  const byAddress = whereAddressesSitAmong(db, tenantId, note.id, inside, compared);

  let similar: { title: string; panelIds: string[] }[] = [];
  let lookup: LookupVote[] = [];
  if (noteReading && noteReading.length > 0) {
    const readings = new Map<string, number[]>();
    for (const ids of inGroups(compared.map((one) => one.id))) {
      for (const row of db
        .select({ id: itemMeanings.itemId, reading: itemMeanings.reading })
        .from(itemMeanings)
        .where(and(eq(itemMeanings.tenantId, tenantId), eq(itemMeanings.model, model), inArray(itemMeanings.itemId, ids)))
        .all()) {
        readings.set(row.id, row.reading);
      }
    }
    const alike = mostAlike(
      noteReading,
      compared.flatMap((one) => (readings.has(one.id) ? [{ id: one.id, reading: readings.get(one.id)!, sitsOn: one.sitsOn }] : [])),
    );
    similar = alike.slice(0, SIMILAR_NOTES_SHOWN).map(({ note: one }) => ({
      title: titles.get(one.id)!,
      panelIds: [...one.sitsOn].sort((a, b) => (a.since < b.since ? 1 : -1)).map((sitting) => sitting.panelId),
    }));
    // clock-ok: the live read weighs recency against the moment it runs; a replay passes its own.
    lookup = lookupRanking(alike, asOf ?? new Date().toISOString());
  }

  const dashboardNames = new Map(
    db
      .all<{ id: string; name: string }>(sql`SELECT id, name FROM dashboards WHERE tenant_id = ${tenantId} AND workspace_id = ${note.workspaceId}`)
      .map((row) => [row.id, row.name]),
  );
  return {
    panels: taking.map((panel) => ({
      id: panel.id,
      name: panel.name,
      dashboard: dashboardNames.get(panel.dashboardId) ?? '',
      categories: headings.get(panel.id) ?? [],
      holds: holds.get(panel.id) ?? [],
    })),
    similar,
    lookup,
    addresses: byAddress.addresses,
    companies: byAddress.companies,
    items: nearest.slice(0, OPEN_ITEMS_READ).map((one) => ({
      id: one.id,
      title: one.title,
      description: one.description === null ? null : one.description.slice(0, 200),
      panelName: places.get(one.id) ?? null,
      fromSource: one.source !== 'internal' && one.source !== 'mcp' && one.source !== 'web' && !isChatSource(one.source),
    })),
  };
}

/**
 * The addresses that are yours across the tenant's connections, every Workspace and connector (issue 2169): the one read the
 * addresses an Item gains and the addresses a note is filed by both leave out. Read in the caller's transaction where there is one.
 */
export function addressesOfYours(db: Pick<AccountDb, 'select'>, tenantId: string): Set<string> {
  return addressesOfYourConnections(
    db
      .select({ displayName: connectorAccounts.displayName, ownAlias: connectorAccounts.ownAlias })
      .from(connectorAccounts)
      .where(eq(connectorAccounts.tenantId, tenantId))
      .all(),
  );
}

/**
 * Where notes sharing the waiting note's addresses or their company parts sit,
 * for `filingContextFor` ("Inbox filing suggestions: a Gmail email's addresses
 * are dropped when it is brought in…", issue 2168): among `placed`, the notes
 * placed most recently, and the notes inside them at any depth, each of which
 * counts for the Panels the placed note it is inside sits on. **Bounded**: the
 * notes inside are read through `item_children_tenant_parent` up to
 * `NOTES_INSIDE_READ`, and the read stops there. The note itself, the Items
 * inside it, a dismissed note, what is inside a dismissed note (back in the
 * Inbox) and a removed link never count. Child links and
 * addresses are read as they are now, also in a replay. Nothing is read for a
 * note with no address known.
 */
function whereAddressesSitAmong(
  db: AccountDb,
  tenantId: string,
  noteId: string,
  inside: ReadonlySet<string>,
  placed: readonly { id: string; sitsOn: { panelId: string }[]; since: string }[],
): { addresses: AddressSeen[]; companies: CompanySeen[] } {
  const held = db.select({ addresses: items.addresses }).from(items).where(and(eq(items.tenantId, tenantId), eq(items.id, noteId))).get()?.addresses ?? [];
  // Yours are left out as they are now, before the cut and the company parts, and from the notes counted below, so an address kept before a mailbox was connected stops counting (issue 2169).
  const yours = held.length === 0 ? null : addressesOfYours(db, tenantId);
  const own = yours === null ? held : held.filter((address) => !yours.has(address));
  if (own.length === 0 || placed.length === 0) return whereAddressesSit(own, []);
  const countsFor = new Map<string, { panelIds: Set<string>; since: string }>();
  const count = (itemId: string, panelIds: readonly string[], since: string) => {
    if (itemId === noteId || inside.has(itemId)) return;
    const held = countsFor.get(itemId) ?? countsFor.set(itemId, { panelIds: new Set(), since }).get(itemId)!;
    for (const panelId of panelIds) held.panelIds.add(panelId);
    if (since > held.since) held.since = since;
  };
  const placedById = new Map(placed.map((one) => [one.id, one]));
  for (const one of placed) count(one.id, one.sitsOn.map((sitting) => sitting.panelId), one.since);

  let read = 0;
  for (const ids of inGroups([...placedById.keys()])) {
    if (read >= NOTES_INSIDE_READ) break;
    const rows = db.all<{ child_id: string; top_id: string }>(
      sql`WITH RECURSIVE down(child_id, top_id) AS (
             SELECT child_id, parent_id FROM item_children
              WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND parent_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
             UNION
             SELECT c.child_id, down.top_id FROM item_children c JOIN down ON c.parent_id = down.child_id
               JOIN items p ON p.tenant_id = c.tenant_id AND p.id = c.parent_id
              WHERE c.tenant_id = ${tenantId} AND c.deleted_at IS NULL AND p.deleted_at IS NULL)
           SELECT child_id, top_id FROM down LIMIT ${NOTES_INSIDE_READ - read}`,
    );
    read += rows.length;
    for (const row of rows) {
      const top = placedById.get(row.top_id);
      if (top) count(row.child_id, top.sitsOn.map((sitting) => sitting.panelId), top.since);
    }
  }

  const counted: NoteCounted[] = [];
  for (const ids of inGroups([...countsFor.keys()])) {
    for (const row of db
      .select({ id: items.id, addresses: items.addresses })
      .from(items)
      .where(and(eq(items.tenantId, tenantId), inArray(items.id, ids), isNull(items.deletedAt), isNotNull(items.addresses)))
      .all()) {
      const held = countsFor.get(row.id)!;
      // Yours are left out of what is counted too, so an older note holding only your own address decides nothing (issue 2169).
      const theirs = (row.addresses ?? []).filter((address) => !yours!.has(address));
      if (theirs.length > 0) counted.push({ addresses: theirs, panelIds: [...held.panelIds], since: held.since });
    }
  }
  return whereAddressesSit(own, counted);
}

/** What `filingContextFor` answers. */
export type FilingContext = ReturnType<typeof filingContextFor>;

/** A note's first filing out of the Inbox, as the scoring command lists it. */
export interface FirstFiling {
  itemId: string;
  workspaceId: string;
  decidedAt: string;
}

/**
 * The last `count` notes filed out of the Inbox for the first time, newest
 * first, across the filing record and the older Panel-only one ("Inbox filing
 * suggestions: there is no way to tell how often the suggestion is right",
 * issue 2107).
 *
 * **First**: an Item the older record holds twice, or both records hold, counts
 * once, at its earliest filing, in the Workspace that filing was made in. **A
 * note with no captured text, or dismissed rather than merged away, is left out**:
 * the first has nothing to suggest from and the second no place it sits now to
 * score against. Read only by the scoring route.
 */
export function firstFilingsOf(db: AccountDb, tenantId: string, count: number): FirstFiling[] {
  return db
    .all<{ item_id: string; workspace_id: string; decided_at: string }>(
      sql`SELECT f.item_id AS item_id, f.workspace_id AS workspace_id, min(f.decided_at) AS decided_at
            FROM (SELECT item_id, workspace_id, decided_at FROM filing_decisions WHERE tenant_id = ${tenantId}
                  UNION ALL
                  SELECT item_id, workspace_id, decided_at FROM decision_history WHERE tenant_id = ${tenantId}) f
            JOIN items i ON i.id = f.item_id AND i.tenant_id = ${tenantId}
           WHERE i.captured_message IS NOT NULL AND (i.deleted_at IS NULL OR i.merged_into_id IS NOT NULL)
           GROUP BY f.item_id
           ORDER BY decided_at DESC, f.item_id DESC
           LIMIT ${count}`,
    )
    .map((row) => ({ itemId: row.item_id, workspaceId: row.workspace_id, decidedAt: row.decided_at }));
}

/** One note to replay: what it said, when it was first filed and where it sits now. */
export interface NoteToReplay {
  id: string;
  workspaceId: string;
  workspaceName: string;
  capturedMessage: string;
  title: string;
  description: string | null;
  decidedAt: string;
  /** How the first filing was made, as its record says; null where it does not (the older record, a client that did not say, MCP). */
  how: FiledHow | null;
  sitsNow: {
    /** Every live Panel holding it. */
    panels: { id: string; name: string }[];
    /** Every Item it is inside. */
    inside: { id: string; title: string }[];
    /** The Item it was merged into, where it was. */
    mergedInto: { id: string; title: string } | null;
  };
}

/**
 * What the replay of one note needs besides the context it is offered
 * (`filingContextFor` with the filing's time): its words, the Workspace and
 * moment it was first filed, and the answer key, where it sits now (the
 * parent issue "Inbox filing suggestions: how often the suggestion is right is
 * unknown and seems to be falling" scores against the place a note ended up). Null where the note, its filing or its Workspace is gone.
 */
export function noteToReplay(db: AccountDb, tenantId: string, itemId: string): NoteToReplay | null {
  const note = db
    .select({ id: items.id, capturedMessage: items.capturedMessage, title: items.title, description: items.description, mergedIntoId: items.mergedIntoId })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), eq(items.id, itemId)))
    .get();
  if (!note || note.capturedMessage === null) return null;
  const filing = db
    .all<{ workspace_id: string; decided_at: string; how: FiledHow | null }>(
      sql`SELECT workspace_id, decided_at, how
            FROM (SELECT workspace_id, decided_at, how FROM filing_decisions WHERE tenant_id = ${tenantId} AND item_id = ${itemId}
                  UNION ALL
                  SELECT workspace_id, decided_at, NULL AS how FROM decision_history WHERE tenant_id = ${tenantId} AND item_id = ${itemId})
           ORDER BY decided_at ASC
           LIMIT 1`,
    )
    .at(0);
  if (!filing?.workspace_id || !filing.decided_at) return null;
  const workspace = getWorkspace(db, tenantId, filing.workspace_id);
  if (!workspace) return null;

  const panelsHolding = db.all<{ id: string; name: string }>(
    sql`SELECT p.id AS id, p.name AS name FROM panel_items f JOIN panels p ON p.id = f.panel_id JOIN dashboards d ON d.id = p.dashboard_id
         WHERE f.tenant_id = ${tenantId} AND f.item_id = ${itemId} AND p.deleted_at IS NULL AND p.kind <> 'text' AND d.deleted_at IS NULL`,
  );
  // Only a Panel the suggestion could have named: one of the filing's Workspace that takes Items and is not set to Never propose.
  const nameable = new Set(
    listPanelsInWorkspace(db, tenantId, workspace.id)
      .filter((panel) => panelTakesItems(panel) && !panel.neverPropose)
      .map((panel) => panel.id),
  );
  const holders = db.all<{ id: string; title: string }>(
    sql`SELECT p.id AS id, p.title AS title FROM item_children c JOIN items p ON p.id = c.parent_id AND p.tenant_id = c.tenant_id
         WHERE c.tenant_id = ${tenantId} AND c.child_id = ${itemId} AND c.deleted_at IS NULL AND p.deleted_at IS NULL`,
  );
  const mergedInto =
    note.mergedIntoId === null
      ? null
      : (db
          .select({ id: items.id, title: items.title })
          .from(items)
          .where(and(eq(items.tenantId, tenantId), eq(items.id, note.mergedIntoId)))
          .get() ?? null);
  return {
    id: note.id,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    capturedMessage: note.capturedMessage,
    title: note.title,
    description: note.description,
    decidedAt: filing.decided_at,
    how: filing.how ?? null,
    sitsNow: { panels: panelsHolding.filter((panel) => nameable.has(panel.id)), inside: holders, mergedInto },
  };
}

/**
 * One Item a settled filing's refresh reads again: the note and the two texts
 * it carries now are what the suggestions are read from (`suggest-a-filing.v3`).
 */
export interface UnfiledCandidate {
  id: string;
  workspaceId: string;
  capturedMessage: string;
  title: string;
  description: string | null;
  filingSuggestions: FilingSuggestion[] | null;
}

/**
 * The notes filed in one Workspace since `since`, each with the meaning stored
 * for it from `model`, `null` where nothing has read it yet - what a filing's
 * refresh of the rest of the Inbox weighs the unfiled Items against
 * (`itemsToReadAgain`, `domain/panel-refresh.ts`; "Cut what cleaning up a
 * captured note costs", issue 887).
 *
 * **A filing is a `filing_decisions` row**, the record of a note's first filing
 * out of the Inbox, of any of the three kinds, and the same one that fires the
 * refresh ("Inbox filing suggestions: Cockpit learns only from Panel filings",
 * issue 2038). A reading emptied because its
 * Item's texts were reads as none (`forgetMeaning`).
 */
export function filingMeaningsSince(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  since: string,
  model: string,
): (number[] | null)[] {
  return db
    .select({ reading: itemMeanings.reading })
    .from(filingDecisions)
    .leftJoin(
      itemMeanings,
      and(
        eq(itemMeanings.itemId, filingDecisions.itemId),
        eq(itemMeanings.tenantId, tenantId),
        eq(itemMeanings.model, model),
      ),
    )
    .where(
      and(
        eq(filingDecisions.tenantId, tenantId),
        eq(filingDecisions.workspaceId, workspaceId),
        gt(filingDecisions.decidedAt, since),
      ),
    )
    .all()
    .map((row) => (row.reading === null || row.reading.length === 0 ? null : row.reading));
}

/** How many ids one query names: a Durable Object's SQLite takes 100 bound values, and the tenant and model are two of them. */
const IDS_PER_QUERY = 50;

/**
 * The meaning stored from `model` for each of these Items, `null` for one
 * nothing has read - in the order given.
 */
export function meaningsOfItems(
  db: AccountDb,
  tenantId: string,
  itemIds: readonly string[],
  model: string,
): { itemId: string; reading: number[] | null }[] {
  const held = new Map<string, number[]>();
  for (let from = 0; from < itemIds.length; from += IDS_PER_QUERY) {
    const group = itemIds.slice(from, from + IDS_PER_QUERY);
    for (const row of db
      .select({ itemId: itemMeanings.itemId, reading: itemMeanings.reading })
      .from(itemMeanings)
      .where(and(eq(itemMeanings.tenantId, tenantId), eq(itemMeanings.model, model), inArray(itemMeanings.itemId, group)))
      .all()) {
      held.set(row.itemId, row.reading);
    }
  }
  return itemIds.map((itemId) => {
    const reading = held.get(itemId);
    return { itemId, reading: reading === undefined || reading.length === 0 ? null : reading };
  });
}

/**
 * The addresses of the notes filed in one Workspace since `since`, and of each
 * candidate, with the person's own left out of both so two emails are never
 * linked by them ("Inbox filing suggestions: filing an email re-suggests only
 * waiting notes with similar words…", issue 2170). Read in the same store call as
 * the meanings above, in separate reads of `items`, `filing_decisions` and `connector_accounts`: nothing here reaches the Workspace read.
 * `filed` is empty where `since` is null, the previous refresh being unknown.
 */
export function addressesForRefresh(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  since: string | null,
  candidateIds: readonly string[],
): { filed: string[]; candidates: Map<string, string[]> } {
  const heldBy = (ids: readonly string[]): { id: string; addresses: string[] }[] => {
    const rows: { id: string; addresses: string[] }[] = [];
    for (let from = 0; from < ids.length; from += IDS_PER_QUERY) {
      for (const row of db
        .select({ id: items.id, addresses: items.addresses })
        .from(items)
        .where(and(eq(items.tenantId, tenantId), inArray(items.id, ids.slice(from, from + IDS_PER_QUERY)), isNotNull(items.addresses)))
        .all()) {
        if (row.addresses && row.addresses.length > 0) rows.push({ id: row.id, addresses: row.addresses });
      }
    }
    return rows;
  };
  const filedIds =
    since === null
      ? []
      : [
          ...new Set(
            db
              .select({ itemId: filingDecisions.itemId })
              .from(filingDecisions)
              .where(and(eq(filingDecisions.tenantId, tenantId), eq(filingDecisions.workspaceId, workspaceId), gt(filingDecisions.decidedAt, since)))
              .all()
              .map((row) => row.itemId),
          ),
        ];
  const filedRows = heldBy(filedIds);
  const candidateRows = heldBy(candidateIds);
  if (filedRows.length === 0 || candidateRows.length === 0) return { filed: [], candidates: new Map() };
  const yours = addressesOfYours(db, tenantId);
  const theirs = (all: readonly string[]) => all.filter((address) => !yours.has(address));
  return {
    filed: [...new Set(filedRows.flatMap((row) => theirs(row.addresses)))],
    candidates: new Map(candidateRows.map((row) => [row.id, theirs(row.addresses)])),
  };
}

export function commandAlreadyApplied(db: AccountDb, commandId: string): boolean {
  return db.select().from(commands).where(eq(commands.commandId, commandId)).all().length > 0;
}

/**
 * Whether an Item is filed on any Panel at all - the boundary a routing
 * proposal may not cross once true, being filed being the only way a routing
 * settles ("Propose where a captured note belongs, without filing it there",
 * issue 298), and what tells a first-ever filing apart from a reorganizing
 * one for `decision_history` ("Learn where notes belong from where you
 * actually file them", issue 299).
 *
 * **Excludes a filing whose Panel or Dashboard has since been deleted**,
 * exactly as `listFilingsInWorkspace` does and for the same reason: deleting
 * a Panel tombstones it without touching the `panel_items` rows that pointed
 * at it, which is what puts the Item back in the Inbox - so a row surviving
 * there is not evidence the Item is still filed anywhere a person can see.
 * Without this, an Item whose only Panel was deleted would read as filed
 * forever, permanently refusing it a fresh proposal and, now, permanently
 * losing the decision-history entry its next, genuinely-first-seen filing
 * ought to write.
 */
export function isItemFiled(db: AccountDb, tenantId: string, itemId: string): boolean {
  return (
    db
      .select({ panelId: panelItems.panelId })
      .from(panelItems)
      .innerJoin(panels, eq(panelItems.panelId, panels.id))
      .innerJoin(dashboards, eq(panels.dashboardId, dashboards.id))
      .where(
        and(
          eq(panelItems.tenantId, tenantId),
          eq(panelItems.itemId, itemId),
          panelIsLive(),
          isNull(dashboards.deletedAt),
        ),
      )
      .limit(1)
      .all().length > 0
  );
}

/**
 * The Panels an Item is filed on, in the order they hold it: the ones a person
 * can still see, as `isItemFiled` counts them ("Recurring items: there is no way
 * to make an Item repeat from the Item itself", issue 2234), which the Item that
 * follows it is filed on too.
 */
export function livePanelIdsOf(db: AccountDb, tenantId: string, itemId: string): string[] {
  return db
    .select({ panelId: panelItems.panelId })
    .from(panelItems)
    .innerJoin(panels, eq(panelItems.panelId, panels.id))
    .innerJoin(dashboards, eq(panels.dashboardId, dashboards.id))
    .where(and(eq(panelItems.tenantId, tenantId), eq(panelItems.itemId, itemId), panelIsLive(), isNull(dashboards.deletedAt)))
    .orderBy(asc(panelItems.panelId))
    .all()
    .map((row) => row.panelId);
}

/** Where an Item came from as the row names it: the connector that brought it where there is one, and otherwise the kind of source (`Item.source`). */
const effectiveSource = sql<string>`coalesce(${items.sourceConnector}, ${items.source})`;

// --- Runs: an Item sent to Claude, or one an Agent started -------------------

const runColumns = {
  id: agentRuns.id,
  itemId: agentRuns.itemId,
  agentId: agentRuns.agentId,
  agentName: agents.name,
  agentDeletedAt: agents.deletedAt,
  status: agentRuns.status,
  sessionUrl: agentRuns.sessionUrl,
  reason: agentRuns.reason,
  startedAt: agentRuns.startedAt,
  waiting: agentRunActivity.waiting,
  destination: agentRuns.destination,
  folder: agentRuns.folder,
  stage: agentRuns.stage,
  resultUrl: agentRuns.resultUrl,
  note: agentRuns.note,
  lastReportAt: agentRuns.lastReportAt,
};

/**
 * A run as the row draws it: the Agent named as it is now, and one deleted
 * since by nobody's name (issue 571, "the chip names a deleted agent").
 */
function runFrom(row: {
  id: string;
  itemId: string;
  agentId: string;
  agentName: string | null;
  agentDeletedAt: string | null;
  status: AgentRun['status'];
  sessionUrl: string | null;
  reason: string | null;
  startedAt: string;
  waiting: boolean | null;
  destination: AgentRun['destination'];
  folder: string | null;
  stage: string | null;
  resultUrl: string | null;
  note: string | null;
  lastReportAt: string | null;
}): AgentRun {
  const { agentDeletedAt, agentName, ...run } = row;
  return {
    ...run,
    waiting: row.waiting ?? false,
    agentName: agentDeletedAt ? null : agentName,
  };
}

/**
 * Every open run on one Workspace's open Items, oldest first (issue 571).
 *
 * **Joined against Items still to be done.** Done and Dismiss end the run
 * themselves; this keeps a run an Item's Done or Dismiss never ended
 * from counting on the dock for good.
 */
export function listOpenAgentRuns(db: AccountDb, tenantId: string, workspaceId: string): AgentRun[] {
  return db
    .select(runColumns)
    .from(agentRuns)
    .innerJoin(
      items,
      and(eq(items.id, agentRuns.itemId), isNull(items.completedAt), isNull(items.deletedAt)),
    )
    .leftJoin(agents, eq(agents.id, agentRuns.agentId))
    .leftJoin(agentRunActivity, eq(agentRunActivity.runId, agentRuns.id))
    .where(
      and(
        eq(agentRuns.tenantId, tenantId),
        // Or an Item sent to Claude that is drawn here: one sent from an Inbox
        // before it belongs to a Workspace is in every Inbox, and one filed
        // since belongs to where it was filed (issue 1159). An Agent's run is
        // listed only where it was started, as it always was.
        or(
          eq(agentRuns.workspaceId, workspaceId),
          and(
            isNotNull(agentRuns.destination),
            or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
          ),
        ),
        isNull(agentRuns.endedAt),
      ),
    )
    .orderBy(asc(agentRuns.startedAt), asc(agentRuns.id))
    .all()
    .map(runFrom);
}

/** One Item's open run, or undefined - what a second start on it is checked against. */
export function openAgentRunOn(db: AccountDb, tenantId: string, itemId: string): AgentRun | undefined {
  const row = db
    .select(runColumns)
    .from(agentRuns)
    .leftJoin(agents, eq(agents.id, agentRuns.agentId))
    .leftJoin(agentRunActivity, eq(agentRunActivity.runId, agentRuns.id))
    .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.itemId, itemId), isNull(agentRuns.endedAt)))
    .get();
  return row ? runFrom(row) : undefined;
}

/** Whether any run other than this one started on the Item at or after `since` - what stops an undo reopening an older run beside a newer one. */
export function anotherRunStartedSince(
  db: AccountDb,
  tenantId: string,
  itemId: string,
  runId: string,
  since: string,
): boolean {
  return (
    db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.tenantId, tenantId),
          eq(agentRuns.itemId, itemId),
          ne(agentRuns.id, runId),
          gte(agentRuns.startedAt, since),
        ),
      )
      .get() !== undefined
  );
}

/** One run, open or ended, with the Workspace it belongs to - or undefined. */
export function getAgentRun(
  db: AccountDb,
  tenantId: string,
  runId: string,
): (AgentRun & { workspaceId: string; endedAt: string | null }) | undefined {
  const row = db
    .select({ ...runColumns, workspaceId: agentRuns.workspaceId, endedAt: agentRuns.endedAt })
    .from(agentRuns)
    .leftJoin(agents, eq(agents.id, agentRuns.agentId))
    .leftJoin(agentRunActivity, eq(agentRunActivity.runId, agentRuns.id))
    .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, runId)))
    .get();
  if (!row) return undefined;
  const { workspaceId, endedAt, ...rest } = row;
  return { ...runFrom(rest), workspaceId, endedAt };
}

/**
 * The open Run a conversation reports on ("Send to Claude: a finished or
 * dropped task never reaches the Item", issue 2142), through
 * `agent_runs_tenant_conversation`, so it reads the one row and not the
 * account's runs. The one it reported on last where a conversation holds more
 * than one (a first report for another Item names a second Run), the later
 * sent breaking a tie; none where every Run it had has ended.
 */
export function openAgentRunOfConversation(db: AccountDb, tenantId: string, conversationId: string): string | undefined {
  return openRunOfConversationQuery(db, tenantId, conversationId).get()?.id;
}

/** The query `openAgentRunOfConversation` runs, on its own so a test can read its plan. */
export function openRunOfConversationQuery(db: AccountDb, tenantId: string, conversationId: string) {
  return db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.conversationId, conversationId), isNull(agentRuns.endedAt)))
    .orderBy(desc(sql`coalesce(${agentRuns.lastReportAt}, ${agentRuns.startedAt})`), desc(agentRuns.startedAt))
    .limit(1);
}

/** The conversation id a Run holds, or null where Claude has not reported one. */
export function conversationOfAgentRun(db: AccountDb, tenantId: string, runId: string): string | null {
  return (
    db
      .select({ conversationId: agentRuns.conversationId })
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, runId)))
      .get()?.conversationId ?? null
  );
}

/** The start a Run's send used, or null where it used none. */
export function startOfAgentRun(db: AccountDb, tenantId: string, runId: string): string | null {
  return (
    db
      .select({ startId: agentRuns.startId })
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, runId)))
      .get()?.startId ?? null
  );
}

// --- starts: a saved first line, and the sends that began with one (issue 2144) --

/**
 * Every live start of the account with how many sends used each, for the send
 * window ("Send to Claude: a way of starting used on every send has to be typed
 * every time…", issue 2144). The starts are read whole (tens of rows); the count is
 * one grouped read of the account's sends that named a start.
 */
export function liveClaudeStarts(db: AccountDb, tenantId: string): ClaudeStart[] {
  const starts = db
    .select({ id: claudeStarts.id, label: claudeStarts.label, line: claudeStarts.line, destination: claudeStarts.destination, folder: claudeStarts.folder })
    .from(claudeStarts)
    .where(and(eq(claudeStarts.tenantId, tenantId), isNull(claudeStarts.deletedAt)))
    .orderBy(asc(claudeStarts.createdAt), asc(claudeStarts.id))
    .all();
  if (starts.length === 0) return [];
  const used = new Map(
    db
      .select({ startId: agentRuns.startId, uses: sql<number>`count(*)` })
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), isNotNull(agentRuns.startId)))
      .groupBy(agentRuns.startId)
      .all()
      .map((row) => [row.startId, row.uses] as const),
  );
  return starts.map((start) => ({ ...start, uses: used.get(start.id) ?? 0 }));
}

/** The sends of a start that Cockpit's pick reads as its examples: the Items of its latest sends. */
export const START_EXAMPLES_READ = 8;

/** A start's example for the pick: the Item it was used on, by its title, and the Panels that Item is filed on. */
export interface StartExample {
  title: string;
  panels: string[];
}

/**
 * The Items each of these starts was last used on, for Cockpit's pick ("Send to
 * Claude: a saved start has to be switched on by hand on every Item…", issue 2145):
 * **the eight latest sends of each, read through `agent_runs_tenant_start_started`**,
 * so the read is bounded by the starts and never by the account's history. The Item
 * being sent is left out (its own sends are not examples of what it is), and so is
 * an Item that was deleted. An Item sent twice with a start is one example, its
 * latest. Each example carries the names of the live Panels its Item is filed on.
 */
export function startExamples(db: AccountDb, tenantId: string, startIds: readonly string[], exceptItemId: string): Map<string, StartExample[]> {
  const latest = new Map<string, { itemId: string; title: string }[]>();
  for (const startId of startIds) {
    const seen = new Set<string>();
    latest.set(
      startId,
      startExamplesQuery(db, tenantId, startId, exceptItemId)
        .all()
        .filter((row) => !seen.has(row.itemId) && seen.add(row.itemId)),
    );
  }
  const itemIds = [...new Set([...latest.values()].flat().map((row) => row.itemId))];
  const panelsOf = new Map<string, string[]>(itemIds.map((id) => [id, []]));
  if (itemIds.length > 0) {
    const rows = db.all<{ item_id: string; name: string }>(
      sql`SELECT f.item_id AS item_id, p.name AS name FROM panel_items f JOIN panels p ON p.id = f.panel_id JOIN dashboards d ON d.id = p.dashboard_id
           WHERE f.tenant_id = ${tenantId} AND f.item_id IN (${sql.join(itemIds.map((id) => sql`${id}`), sql`, `)}) AND p.deleted_at IS NULL AND p.kind <> 'text' AND d.deleted_at IS NULL
           ORDER BY p.name`,
    );
    for (const row of rows) panelsOf.get(row.item_id)?.push(row.name);
  }
  return new Map([...latest].map(([startId, rows]) => [startId, rows.map((row) => ({ title: row.title, panels: panelsOf.get(row.itemId) ?? [] }))]));
}

/** The query `startExamples` reads one start's latest sends with, on its own so a test can read its plan. */
export function startExamplesQuery(db: AccountDb, tenantId: string, startId: string, exceptItemId: string) {
  return db
    .select({ itemId: agentRuns.itemId, title: items.title })
    .from(agentRuns)
    .innerJoin(items, eq(items.id, agentRuns.itemId))
    .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.startId, startId), ne(agentRuns.itemId, exceptItemId), isNull(items.deletedAt)))
    .orderBy(desc(agentRuns.startedAt))
    .limit(START_EXAMPLES_READ);
}

/** The names of the live Panels an Item is filed on, for the pick: what sort of Item this is. */
export function panelNamesOfItem(db: AccountDb, tenantId: string, itemId: string): string[] {
  return db
    .all<{ name: string }>(
      sql`SELECT p.name AS name FROM panel_items f JOIN panels p ON p.id = f.panel_id JOIN dashboards d ON d.id = p.dashboard_id
           WHERE f.tenant_id = ${tenantId} AND f.item_id = ${itemId} AND p.deleted_at IS NULL AND p.kind <> 'text' AND d.deleted_at IS NULL
           ORDER BY p.name`,
    )
    .map((row) => row.name);
}

/**
 * Records that these sends used a start, those that used none only: the start's first examples are the two sends that made it.
 * **Only a send that opened where the start opens**: an earlier send of the same ask to the other destination is not an example
 * of a start that opens elsewhere.
 */
export function useStartOnSends(db: InTheStore, tenantId: string, runIds: readonly string[], startId: string, destination: ClaudeDestination): void {
  if (runIds.length === 0) return;
  db.update(agentRuns)
    .set({ startId })
    .where(and(eq(agentRuns.tenantId, tenantId), inArray(agentRuns.id, [...runIds]), isNull(agentRuns.startId), eq(agentRuns.destination, destination)))
    .run();
}

/** Replaces a live start's line; how many starts changed (none where it is not live or already says it). */
export function changeStartLine(db: InTheStore, tenantId: string, startId: string, line: string, at: string): number {
  return db
    .update(claudeStarts)
    .set({ line, updatedAt: at })
    .where(and(eq(claudeStarts.tenantId, tenantId), eq(claudeStarts.id, startId), isNull(claudeStarts.deletedAt), ne(claudeStarts.line, line)))
    .returning({ id: claudeStarts.id })
    .all().length;
}

/**
 * Keeps the repository a session reported on the start its send used ("Send to Claude: every send asks for a folder path…", issue
 * 2146); how many starts changed (none where it is not live or already opens there). A start of another account is not this
 * store's to see.
 */
export function setStartFolder(db: InTheStore, tenantId: string, startId: string, folder: string, at: string): number {
  return db
    .update(claudeStarts)
    .set({ folder, updatedAt: at })
    .where(
      and(
        eq(claudeStarts.tenantId, tenantId),
        eq(claudeStarts.id, startId),
        isNull(claudeStarts.deletedAt),
        or(isNull(claudeStarts.folder), ne(claudeStarts.folder, folder)),
      ),
    )
    .returning({ id: claudeStarts.id })
    .all().length;
}

/** One live start by its id, or undefined. */
export function liveClaudeStart(db: AccountDb, tenantId: string, startId: string) {
  return db
    .select({ id: claudeStarts.id, label: claudeStarts.label, line: claudeStarts.line, destination: claudeStarts.destination, folder: claudeStarts.folder })
    .from(claudeStarts)
    .where(and(eq(claudeStarts.tenantId, tenantId), eq(claudeStarts.id, startId), isNull(claudeStarts.deletedAt)))
    .get();
}

/** The live start of this name (however it is cased) opening in this destination, or undefined: names are one per destination. */
export function liveClaudeStartNamed(db: AccountDb | InTheStore, tenantId: string, label: string, destination: ClaudeDestination) {
  // Compared here, not in SQL, whose `lower()` folds ASCII only: a label that starts with "É" must match itself.
  return db
    .select({ id: claudeStarts.id, label: claudeStarts.label })
    .from(claudeStarts)
    .where(and(eq(claudeStarts.tenantId, tenantId), eq(claudeStarts.destination, destination), isNull(claudeStarts.deletedAt)))
    .all()
    .find((one) => one.label.toLowerCase() === label.toLowerCase());
}

/**
 * What the Item's latest send began with, so the start picked on an Item sticks to
 * it the next time the window opens there: null where it was never sent, otherwise
 * the start that send used (null for none). Read through
 * `agent_runs_tenant_item_started`, so it reads the one row and not the account's runs.
 */
export function latestSendOfItem(db: AccountDb, tenantId: string, itemId: string): { startId: string | null } | null {
  const run = latestSendOfItemQuery(db, tenantId, itemId).get();
  return run ? { startId: run.startId } : null;
}

/** The query `latestSendOfItem` runs, on its own so a test can read its plan. */
export function latestSendOfItemQuery(db: AccountDb, tenantId: string, itemId: string) {
  return db
    .select({ startId: agentRuns.startId })
    .from(agentRuns)
    // A run of the retired Agents has no destination and was no send to Claude: it does not make the Item "sent", which Cockpit's pick reads.
    .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.itemId, itemId), isNotNull(agentRuns.destination)))
    .orderBy(desc(agentRuns.startedAt))
    .limit(1);
}

/** A send as the offer reads it. */
export interface AskedOfRun {
  id: string;
  itemId: string;
  startId: string | null;
  typedLine: string | null;
  askLabel: string | null;
  offerAnswer: 'yes' | 'no' | null;
  startedAt: string;
  /** Where the send opened; null for a run that was no send to Claude. */
  destination: ClaudeDestination | null;
}

const askedColumns = {
  id: agentRuns.id,
  itemId: agentRuns.itemId,
  startId: agentRuns.startId,
  typedLine: agentRuns.typedLine,
  askLabel: agentRuns.askLabel,
  offerAnswer: agentRuns.offerAnswer,
  startedAt: agentRuns.startedAt,
  destination: agentRuns.destination,
};

/** One send of this account as the offer reads it, or undefined where it holds none. */
export function askedOfRun(db: AccountDb, tenantId: string, runId: string): AskedOfRun | undefined {
  return db
    .select(askedColumns)
    .from(agentRuns)
    .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, runId)))
    .get();
}

/**
 * The labels this account already uses for what a send asked, so a new send is
 * given one of them where the ask is the same: its starts' names and the labels of
 * the sends nobody has answered an offer over (through
 * `agent_runs_tenant_label_unanswered`, so not every run of the account).
 */
export function knownAskLabels(db: AccountDb, tenantId: string): string[] {
  const named = db
    .select({ label: claudeStarts.label })
    .from(claudeStarts)
    .where(and(eq(claudeStarts.tenantId, tenantId), isNull(claudeStarts.deletedAt)))
    .all()
    .map((row) => row.label);
  const sent = unansweredLabelsQuery(db, tenantId)
    .all()
    .map((row) => row.label)
    .filter((label): label is string => label !== null);
  return [...new Set([...named, ...sent])];
}

/** The query `knownAskLabels` reads the sends' labels with, on its own so a test can read its plan. */
export function unansweredLabelsQuery(db: AccountDb, tenantId: string) {
  return db
    .selectDistinct({ label: agentRuns.askLabel })
    .from(agentRuns)
    .where(and(eq(agentRuns.tenantId, tenantId), isNotNull(agentRuns.askLabel), isNull(agentRuns.startId), isNull(agentRuns.offerAnswer)));
}

/** Names what a send asked, once: a send already labelled keeps its label. */
export function setAskLabel(db: AccountDb, tenantId: string, runId: string, label: string): void {
  db.update(agentRuns)
    .set({ askLabel: label })
    .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, runId), isNull(agentRuns.askLabel)))
    .run();
}

/**
 * The latest send before this one that asked the same and has no answer to an
 * offer, on another Item: the pair a start is offered over. Read through
 * `agent_runs_tenant_label_unanswered`, so it reads the label's unanswered sends
 * and not the account's runs.
 */
export function earlierUnansweredSend(db: AccountDb, tenantId: string, run: AskedOfRun): AskedOfRun | undefined {
  if (run.askLabel === null) return undefined;
  return earlierUnansweredSendQuery(db, tenantId, run).get();
}

/** The query `earlierUnansweredSend` runs, on its own so a test can read its plan. */
export function earlierUnansweredSendQuery(db: AccountDb, tenantId: string, run: AskedOfRun) {
  return db
    .select(askedColumns)
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.tenantId, tenantId),
        eq(agentRuns.askLabel, run.askLabel ?? ''),
        lt(agentRuns.startedAt, run.startedAt),
        ne(agentRuns.itemId, run.itemId),
        isNull(agentRuns.startId),
        isNull(agentRuns.offerAnswer),
        isNotNull(agentRuns.askLabel),
      ),
    )
    .orderBy(desc(agentRuns.startedAt))
    .limit(1);
}

/** Marks the sends an offer was about as answered, those not yet answered only. Returns how many were. */
export function answerOffer(db: InTheStore, tenantId: string, runIds: readonly string[], answer: 'yes' | 'no'): number {
  return db
    .update(agentRuns)
    .set({ offerAnswer: answer })
    .where(and(eq(agentRuns.tenantId, tenantId), inArray(agentRuns.id, [...runIds]), isNull(agentRuns.offerAnswer)))
    .returning({ id: agentRuns.id })
    .all().length;
}

// --- what Items mean, and which of them say the same thing (issue 407) -------

/**
 * The database, or one of its transactions - what `db.transaction` hands its
 * callback, which is not the database itself.
 *
 * Only the functions below take it. Everything above this line is either read
 * outside a transaction or written by `command-service.ts`, which has its own
 * name for the same type; these are the reads and writes a single store
 * operation does together (`rememberWhatAnItemMeans`, store.ts).
 */
type InTheStore = AccountDb | Parameters<Parameters<AccountDb['transaction']>[0]>[0];

/**
 * Whether an Item is one somebody could still act on at all ("Flag a captured
 * note that says what another one already said", issue 407).
 *
 * Three complementary conditions, and forgetting any one of them acts on
 * something that is not there any more: an Item finished with, one dismissed
 * (which is what deleting one does - functional definition, "Delete/Dismiss"),
 * and one of another account.
 *
 * **It says nothing about Workspaces**, which is what lets the two callers
 * differ: one is asking which Items are worth comparing at all, the other which
 * of the pairs that came out of that a Workspace may draw.
 */
function couldStillBeActedOn(
  // The columns rather than the table, because two of the three callers below
  // are aliases of `items` and an alias is a different type from the table it
  // aliases.
  item: Pick<
    Record<'tenantId' | 'completedAt' | 'deletedAt', Column>,
    'tenantId' | 'completedAt' | 'deletedAt'
  >,
  tenantId: string,
) {
  return and(eq(item.tenantId, tenantId), isNull(item.completedAt), isNull(item.deletedAt));
}

/**
 * The above, and one this Workspace draws - the whole of what makes a pair
 * eligible to be offered in one Workspace.
 *
 * The Workspace half is `listOpenItems`' own, repeated rather than shared
 * because this asks it of a join alias: an Item belonging to no Workspace is
 * drawn in every Workspace's Inbox, so it is eligible in all of them.
 */
function thisWorkspaceCouldActOn(
  item: Pick<
    Record<'tenantId' | 'workspaceId' | 'workspaceDecided' | 'completedAt' | 'deletedAt', Column>,
    'tenantId' | 'workspaceId' | 'workspaceDecided' | 'completedAt' | 'deletedAt'
  >,
  tenantId: string,
  workspaceId: string,
) {
  return and(
    couldStillBeActedOn(item, tenantId),
    or(eq(item.workspaceId, workspaceId), eq(item.workspaceDecided, false)),
  );
}

/**
 * A pair nobody has settled as not a duplicate ("Say a flagged pair is not a
 * duplicate", issue 408) - named for what it returns, since a `notExists`
 * reads backwards otherwise: `listDuplicatesInWorkspace` below keeps a row
 * only where this is true.
 */
function notSettledAsNotADuplicate(db: AccountDb, tenantId: string) {
  return notExists(
    db
      .select({ one: sql`1` })
      .from(duplicateSettlements)
      .where(
        and(
          eq(duplicateSettlements.tenantId, tenantId),
          eq(duplicateSettlements.itemId, itemDuplicates.itemId),
          eq(duplicateSettlements.otherItemId, itemDuplicates.otherItemId),
        ),
      ),
  );
}

/**
 * Every pair of Items in one Workspace that say the same thing - both halves of
 * which the Workspace can still draw and act on, and which nobody has settled
 * as not a duplicate.
 *
 * **Filtered here rather than when the pair is written**, which is what makes
 * dismissing an Item and bringing it back change the marks without touching a
 * row: the pair is a fact about two notes, and whether it is *offered* is a
 * question asked freshly of the state they are in - settling is the same rule
 * once more, asked of a table `replaceDuplicatesOf` never touches, which is
 * what makes a settling outlast the pair being recomputed
 * (`duplicateSettlements`, schema.ts).
 */
export function listDuplicatesInWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
): PossibleDuplicate[] {
  const one = alias(items, 'duplicate_one');
  const other = alias(items, 'duplicate_other');
  return db
    .select({ itemId: itemDuplicates.itemId, otherItemId: itemDuplicates.otherItemId })
    .from(itemDuplicates)
    .innerJoin(one, eq(itemDuplicates.itemId, one.id))
    .innerJoin(other, eq(itemDuplicates.otherItemId, other.id))
    .where(
      and(
        eq(itemDuplicates.tenantId, tenantId),
        thisWorkspaceCouldActOn(one, tenantId, workspaceId),
        thisWorkspaceCouldActOn(other, tenantId, workspaceId),
        notSettledAsNotADuplicate(db, tenantId),
      ),
    )
    .orderBy(itemDuplicates.itemId, itemDuplicates.otherItemId)
    .all();
}

/**
 * Settles a pair as not a duplicate, or takes that back - the write behind
 * "Say a flagged pair is not a duplicate" (issue 408).
 *
 * **Idempotent on the pair, not on the command.** The same settling sent
 * twice writes the same row twice over (`onConflictDoNothing`), and an
 * unsettle naming a pair nobody had settled deletes nothing - both are the
 * ordinary case for a retried or redelivered command, not a fault.
 */
export function settleDuplicate(
  db: InTheStore,
  tenantId: string,
  pair: { itemId: string; otherItemId: string },
  settled: boolean,
  at: string,
): void {
  if (settled) {
    db.insert(duplicateSettlements)
      .values({ tenantId, ...pair, settledAt: at })
      .onConflictDoNothing()
      .run();
  } else {
    db.delete(duplicateSettlements)
      .where(
        and(
          eq(duplicateSettlements.tenantId, tenantId),
          eq(duplicateSettlements.itemId, pair.itemId),
          eq(duplicateSettlements.otherItemId, pair.otherItemId),
        ),
      )
      .run();
  }
}

/**
 * Every other Item's reading this one could be a duplicate of: read by the same
 * model.
 *
 * **Every Item of the account, whatever Workspace or state it is in - open,
 * finished with, dismissed, all of it.** A pair is a fact about two notes, and
 * whether it is *offered* is asked freshly when it is read back
 * (`listDuplicatesInWorkspace` above), so narrowing here as well would be the
 * same rule kept in two places - and the one kept here would be the lossy one:
 * `replaceDuplicatesOf` clears every pair this Item is in before writing the
 * ones it finds, so a candidate left out here takes an existing pair with it
 * and nothing recomputes it back. Finishing with an Item and dismissing one are
 * both reversible (`applySetDone`, `applySetDismissed`, domain/items.ts) and
 * neither re-reads anything on its own, so excluding either state here would
 * lose a pair the moment the *other* side of it was next edited - the same way
 * excluding another Workspace here once did.
 */
export function meaningsToCompareWith(
  db: InTheStore,
  tenantId: string,
  itemId: string,
  model: string,
): { itemId: string; reading: number[] }[] {
  return everyMeaning(db, tenantId, model).filter((other) => other.itemId !== itemId);
}

/**
 * Every reading this account holds from one model - what a whole batch of new
 * readings is compared against, read once rather than once per Item ("Give every
 * item already there a vector", issue 409).
 *
 * **One read per batch is the whole reason this exists.** The pairing is every
 * reading against every other, so asking the store for the set again per Item
 * makes a backfill over an account quadratic in its rows - which on an account
 * of a few thousand notes is megabytes of JSON parsed thousands of times, inside
 * one call.
 */
export function everyMeaning(
  db: InTheStore,
  tenantId: string,
  model: string,
): { itemId: string; reading: number[] }[] {
  return db
    .select({ itemId: itemMeanings.itemId, reading: itemMeanings.reading })
    .from(itemMeanings)
    .where(and(eq(itemMeanings.tenantId, tenantId), eq(itemMeanings.model, model)))
    .all();
}

/**
 * The open Items of this account that nothing has read yet, oldest id first,
 * from `after` onwards - what `pnpm duplicates:backfill` walks ("Give every item
 * already there a vector", issue 409).
 *
 * **"Nothing has read yet" is three states, not one**: no row at all, a row from
 * another model - which the pairing cannot compare against anything and so is no
 * reading at all (`everyMeaning` above filters on the model) - and a row emptied
 * because the Item's two texts were (`forgetMeaning` above), which is a reading
 * pointing nowhere. A note whose texts came back after being emptied is repaired
 * by the third.
 *
 * **Finished with and dismissed are left out here, unlike `everyMeaning`.** This
 * is choosing what to spend a model call on rather than what to compare, and a
 * note nothing can draw a mark on is the one case the job that reads a captured
 * note declines too (`readWhatANoteMeans`, jobs/enrichment.ts).
 *
 * **By id rather than by an offset**, because the run walks this in batches
 * across several calls while writing the rows it just read: an offset would
 * skip whatever the previous batch removed from the answer, and an Item with
 * nothing written on it stays in the answer for ever - so a walk that restarted
 * at the beginning each time would never get past the first batch of them.
 */
export function itemsToRead(
  db: AccountDb,
  tenantId: string,
  model: string,
  after: string | null,
  limit: number,
): { id: string; title: string; description: string | null }[] {
  const nothingHasReadIt = notExists(
    db
      .select({ one: sql`1` })
      .from(itemMeanings)
      .where(
        and(
          eq(itemMeanings.tenantId, tenantId),
          eq(itemMeanings.itemId, items.id),
          eq(itemMeanings.model, model),
          ne(itemMeanings.reading, []),
        ),
      ),
  );
  return db
    .select({ id: items.id, title: items.title, description: items.description })
    .from(items)
    .where(
      and(
        couldStillBeActedOn(items, tenantId),
        after === null ? undefined : gt(items.id, after),
        nothingHasReadIt,
      ),
    )
    .orderBy(asc(items.id))
    .limit(limit)
    .all();
}

/**
 * Writes what an Item means now, over whatever it meant before.
 *
 * One row per Item, replaced rather than appended to: an Item has one current
 * meaning, which is the meaning of the two texts it shows (`itemMeanings`,
 * schema.ts).
 */
export function rememberMeaning(
  db: InTheStore,
  tenantId: string,
  itemId: string,
  model: string,
  reading: number[],
  at: string,
): void {
  db.insert(itemMeanings)
    .values({ itemId, tenantId, model, reading, readAt: at })
    .onConflictDoUpdate({
      target: itemMeanings.itemId,
      set: { model, reading, readAt: at },
    })
    .run();
}

/**
 * Forgets what an Item means, and every pair that was built on it - for an
 * Item whose two texts have been emptied, which now says nothing to compare.
 *
 * **Not just "stop reading it".** Leaving the reading would leave the Item
 * flagged against notes it no longer resembles, on the strength of words nobody
 * can see any more.
 *
 * **The row stays, emptied and stamped with the time, rather than being
 * removed** - a tombstone, the same shape a dismissed Item itself has
 * (architecture, "Tombstones, not deletes"). A tab is told a Workspace has
 * changed by a row being *newer* than the copy it holds
 * (`collectInvalidations`, events.ts), and a row that has gone is newer than
 * nothing: deleting this one would drop the mark on the server and leave every
 * open tab still drawing it until something unrelated made it read again. An
 * emptied reading is also inert by construction rather than by a filter -
 * `howAlike` answers zero for one of no length (domain/duplicates.ts) - and the
 * next reading of this Item writes straight over it (`rememberMeaning` above).
 *
 * Nothing is written where the Item never had a meaning at all, which is also
 * the only case that needs no telling: a pair is only ever written between two
 * Items that both had a reading.
 */
export function forgetMeaning(db: InTheStore, tenantId: string, itemId: string, at: string): void {
  forgetDuplicatesOf(db, tenantId, itemId);
  db.update(itemMeanings)
    .set({ reading: [], readAt: at })
    .where(and(eq(itemMeanings.tenantId, tenantId), eq(itemMeanings.itemId, itemId)))
    .run();
}

/**
 * Clears every pair one Item is in.
 *
 * **Both halves, because a pair is stored one way round.** The Item is the
 * smaller id in some of its pairs and the larger in others, so a delete naming
 * only `item_id` would leave half of what it meant to clear - which is how an
 * edited note keeps a mark it no longer earns.
 */
function forgetDuplicatesOf(db: InTheStore, tenantId: string, itemId: string): void {
  db.delete(itemDuplicates)
    .where(
      and(
        eq(itemDuplicates.tenantId, tenantId),
        or(eq(itemDuplicates.itemId, itemId), eq(itemDuplicates.otherItemId, itemId)),
      ),
    )
    .run();
}

/** Replaces every pair one Item is in with the ones it is in now. */
export function replaceDuplicatesOf(
  db: InTheStore,
  tenantId: string,
  itemId: string,
  pairs: readonly { itemId: string; otherItemId: string; howAlike: number }[],
  at: string,
): void {
  forgetDuplicatesOf(db, tenantId, itemId);
  for (const pair of pairs) {
    db.insert(itemDuplicates)
      .values({ tenantId, ...pair, foundAt: at })
      // The primary key is the pair alone, so a row another account had written
      // under the same two ids would collide rather than be cleared by the
      // delete above, which is scoped to this one. Nothing about such a row is
      // this account's to overwrite, so the one already there stands - which is
      // also why nothing here can happen in the ordinary case: every pair this
      // writes names `itemId`, and every pair naming it has just gone.
      .onConflictDoNothing()
      .run();
  }
}

/**
 * What a connection was granted, read from its stored `granted` column: the
 * codes in it, or `null` for a connection made before the column existed (and
 * for anything that is not a list of codes, which no write makes).
 */
export function grantedFrom(stored: string | null): string[] | null {
  if (stored === null) return null;
  try {
    return z.string().array().safeParse(JSON.parse(stored)).data ?? null;
  } catch {
    return null;
  }
}

/**
 * The source accounts one Workspace has connected, oldest first ("Connect a
 * Microsoft Teams source account", issue 485).
 *
 * **The two sealed columns are not selected**, which is the whole shape of
 * this read: what the window shows is who is connected, and the credential is
 * opened only by the connector that is about to use it. A read that carried
 * it would put it in a snapshot, in a cache and on a wire, all for nothing.
 */
export function sourceAccountsIn(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
): SourceAccount[] {
  return db
    .select({
      id: connectorAccounts.id,
      connectorId: connectorAccounts.connectorId,
      displayName: connectorAccounts.displayName,
      connectedAt: connectorAccounts.connectedAt,
      lastTestedAt: connectorAccounts.lastTestedAt,
      failingBecause: connectionFailures.reason,
      choice: connectorAccounts.choice,
      filesByName: connectorAccounts.filesByName,
      dueInDays: connectorAccounts.dueInDays,
      granted: connectorAccounts.granted,
      ownAlias: connectorAccounts.ownAlias,
    })
    .from(connectorAccounts)
    .leftJoin(connectionFailures, eq(connectionFailures.sourceAccountId, connectorAccounts.id))
    .where(
      and(
        eq(connectorAccounts.tenantId, tenantId),
        eq(connectorAccounts.workspaceId, workspaceId),
      ),
    )
    // The id breaks the tie, because `connected_at` does not: two tabs
    // connecting two accounts at once share a millisecond, and a list whose
    // order moves between reads is one whose rows jump under the pointer.
    .orderBy(asc(connectorAccounts.connectedAt), asc(connectorAccounts.id))
    .all()
    // What it follows is the choice its connection stored, as the value alone:
    // the label is the connector's own and is put beside it where the registry
    // is known (issue 942).
    .map(({ choice, granted, ...account }) => ({
      ...account,
      ...(choice === null ? {} : { follows: choice }),
      granted: grantedFrom(granted),
    }));
}

/**
 * Every connection of one connector in the account, in every live Workspace,
 * oldest first, with what each was granted - the ones a pasted link may be
 * read with ("Read pasted Teams links", issue 1755). Identifiers only, as
 * `sourceAccountsIn` above: the credential is fetched for the one asked.
 */
export function connectionsOfConnector(
  db: AccountDb,
  tenantId: string,
  connectorId: string,
): { id: string; workspaceId: string; granted: string[] | null }[] {
  return db
    .select({ id: connectorAccounts.id, workspaceId: connectorAccounts.workspaceId, granted: connectorAccounts.granted })
    .from(connectorAccounts)
    .innerJoin(workspaces, and(eq(workspaces.tenantId, connectorAccounts.tenantId), eq(workspaces.id, connectorAccounts.workspaceId)))
    .where(and(eq(connectorAccounts.tenantId, tenantId), eq(connectorAccounts.connectorId, connectorId), isNull(workspaces.deletedAt)))
    .orderBy(asc(connectorAccounts.connectedAt), asc(connectorAccounts.id))
    .all()
    .map((row) => ({ ...row, granted: grantedFrom(row.granted) }));
}

/**
 * The connection one Workspace holds to this account at this source, by the
 * key the source names it with - what a push is matched against ("Save a Teams
 * message to Cockpit", issue 486).
 *
 * **Identifiers only, and the credential columns deliberately not among
 * them.** Whether a push belongs to anybody is answered before anything sealed
 * is so much as read, which is what `sealedCredentialOf` below is for and why
 * it is a second read rather than two columns on this one.
 */
export function connectionUnder(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  connectorId: string,
  externalAccountKey: string,
): { id: string } | undefined {
  return db
    .select({ id: connectorAccounts.id })
    .from(connectorAccounts)
    .where(
      and(
        eq(connectorAccounts.tenantId, tenantId),
        eq(connectorAccounts.workspaceId, workspaceId),
        eq(connectorAccounts.connectorId, connectorId),
        eq(connectorAccounts.externalAccountKey, externalAccountKey),
      ),
    )
    .get();
}

/**
 * The sealed credential of one connection, for the connector that is about to
 * use it (issue 486). The only read in the application that names those two
 * columns, and the only path to them is a push already matched to this row by
 * `connectionUnder` above.
 */
export function sealedCredentialOf(
  db: AccountDb,
  tenantId: string,
  sourceAccountId: string,
): { sealedCredential: string; credentialNonce: string; externalAccountKey: string | null } | undefined {
  return db
    .select({
      sealedCredential: connectorAccounts.encryptedCredential,
      credentialNonce: connectorAccounts.credentialNonce,
      externalAccountKey: connectorAccounts.externalAccountKey,
    })
    .from(connectorAccounts)
    .where(
      and(eq(connectorAccounts.tenantId, tenantId), eq(connectorAccounts.id, sourceAccountId)),
    )
    .get();
}

/**
 * One connected source account by its id, or `undefined` - what
 * `command-service.ts` checks before disconnecting, so a disconnect naming a
 * row that is no longer there is a 404 rather than a delete that quietly
 * matches nothing.
 */
export function getSourceAccount(
  db: AccountDb,
  tenantId: string,
  sourceAccountId: string,
):
  | {
      id: string;
      workspaceId: string;
      connectorId: string;
      externalAccountKey: string | null;
      choice: string | null;
      filesByName: boolean;
      dueInDays: number | null;
      ownAlias: string | null;
    }
  | undefined {
  return db
    .select({
      id: connectorAccounts.id,
      workspaceId: connectorAccounts.workspaceId,
      connectorId: connectorAccounts.connectorId,
      externalAccountKey: connectorAccounts.externalAccountKey,
      choice: connectorAccounts.choice,
      filesByName: connectorAccounts.filesByName,
      dueInDays: connectorAccounts.dueInDays,
      ownAlias: connectorAccounts.ownAlias,
    })
    .from(connectorAccounts)
    .where(
      and(eq(connectorAccounts.tenantId, tenantId), eq(connectorAccounts.id, sourceAccountId)),
    )
    .get();
}

/**
 * The due date a pulled connection gave this Item, or null where it gave none
 * or the Item was not brought in by one - what makes the Item's date "still the
 * connection's" while it equals it (issue 1409).
 */
export function givenDueDateOf(db: AccountDb, tenantId: string, itemId: string): string | null {
  return (
    db
      .select({ givenDueDate: pulledLinks.givenDueDate })
      .from(pulledLinks)
      .where(and(eq(pulledLinks.tenantId, tenantId), eq(pulledLinks.itemId, itemId)))
      .get()?.givenDueDate ?? null
  );
}
