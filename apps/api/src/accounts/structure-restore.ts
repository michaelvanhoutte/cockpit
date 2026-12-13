import { and, eq, sql } from 'drizzle-orm';
import { MOST_NAMED_IN_A_REMOVAL, flowListOf, itemLabel, type CommandPayload, type Removal, type Restoral, type StoredPanelKind } from '@cockpit/shared';
import type { AccountDb } from './client.js';
import { commands, dashboards, items, layoutRows, panelItems, panelPlacements, panels } from './schema.js';
import { getWorkspace, itemsInTheInboxNow, layoutOfDashboard, listDashboards, listLayoutRows, listPlacements, panelNamesTaken } from './repo.js';
import { listStageLists, stageNameForApp } from './stages.js';
import { itemsFiledOnPanels, panelsFiledOn, stageFollowsOneFlow } from './one-flow.js';
import { arrangementRows, panelNameForMove, LAYOUT_ROW_VALUES_PER_ROW, PLACEMENT_VALUES_PER_ROW } from '../domain/panels.js';
import { inBatchesOf } from '../domain/statements.js';
import { foldName } from '../domain/names.js';
import { comesOffTheRestored, deletedPlaceFrom, restoredRows, stageComesBack, type DeletedPlace, type RestoredPlace, type StoredRow } from '../domain/structure-restore.js';

type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];
type Db = AccountDb | InATransaction;
type CommandRow = typeof commands.$inferInsert;

/**
 * What a delete of a Panel or Dashboard keeps, and how its restore puts it back ("MCP structure tools: a Panel or
 * Dashboard deleted over MCP can't be put back…", issue 2317). **Every delete keeps it, from the app or MCP**:
 * `delete_panel` writes the Panel's place (`placeOfPanel`) on its row, and both deletes have `settleOneFlow` keep each
 * stage they clear on its Item with their own id. `restore_panel` and `restore_dashboard` are each one transaction, and
 * what the person changed since wins: the decisions are `domain/structure-restore.ts`'s, on facts read here.
 *
 * **A restore reads its Items through `items_tenant_stage_cleared_by`** (`itemsClearedByQuery`), so it is bounded by the
 * Items its delete cleared however many the account holds, and **no statement binds more than a handful of values**:
 * each Item is read and written on its own, and the record is cleared by one statement naming the delete's id.
 */

/** A restore naming a Panel or Dashboard this account never held: said as matching nothing, another account's ids included. */
export class NothingToRestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NothingToRestoreError';
  }
}

/** A restore of something that is there already, or whose Dashboard or Workspace is deleted: refused, nothing written. */
export class RestoreRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RestoreRefusedError';
  }
}

const quoted = (name: string) => JSON.stringify(name);

/** Where a Panel sits in its Dashboard's Layout, as `panels.deleted_place` keeps it, or null where it is on none. */
export function placeOfPanel(db: Db, tenantId: string, dashboardId: string, panelId: string): string | null {
  const at = db.get<{ layout_id: string; row_index: number; position: number; span: number }>(
    sql`SELECT p.layout_id, p.row_index, p.position, p.span FROM panel_placements p
          JOIN layouts l ON l.id = p.layout_id AND l.tenant_id = p.tenant_id
         WHERE p.tenant_id = ${tenantId} AND p.panel_id = ${panelId} AND l.dashboard_id = ${dashboardId}`,
  );
  if (!at) return null;
  // A row holds four Panels at most, so this reads three.
  const beside = db
    .all<{ panel_id: string }>(
      sql`SELECT panel_id FROM panel_placements WHERE tenant_id = ${tenantId} AND layout_id = ${at.layout_id} AND row_index = ${at.row_index} AND panel_id != ${panelId} ORDER BY position`,
    )
    .map((row) => row.panel_id);
  return JSON.stringify({ row: at.row_index, position: at.position, span: at.span, beside } satisfies DeletedPlace);
}

/** The Items with a live card on this whiteboard, which a card files: who its delete may leave in the Inbox. */
export function cardItemsOnPanel(db: Db, tenantId: string, panelId: string): string[] {
  return db
    .all<{ item_id: string }>(sql`SELECT DISTINCT item_id FROM board_cards WHERE tenant_id = ${tenantId} AND panel_id = ${panelId} AND deleted_at IS NULL`)
    .map((row) => row.item_id);
}

/** The Items with a live card on a whiteboard of this Dashboard. */
export function cardItemsOnDashboard(db: Db, tenantId: string, dashboardId: string): string[] {
  return db
    .all<{ item_id: string }>(
      sql`SELECT DISTINCT c.item_id FROM board_cards c JOIN panels p ON p.id = c.panel_id AND p.tenant_id = c.tenant_id
           WHERE c.tenant_id = ${tenantId} AND p.dashboard_id = ${dashboardId} AND p.deleted_at IS NULL AND c.deleted_at IS NULL`,
    )
    .map((row) => row.item_id);
}

/** Item labels, the first `MOST_NAMED_IN_A_REMOVAL` of them, each read on its own. */
function labelsOf(db: Db, tenantId: string, itemIds: readonly string[]): string[] {
  return itemIds.slice(0, MOST_NAMED_IN_A_REMOVAL).map((id) => {
    const row = db.get<{ title: string }>(sql`SELECT title FROM items WHERE tenant_id = ${tenantId} AND id = ${id}`);
    return row ? itemLabel(row) : id;
  });
}

/** The stage names Items are told by, in the Workspace whose lists hold them. */
function stageNamer(db: Db, tenantId: string, workspaceId: string) {
  const lists = listStageLists(db, tenantId, workspaceId);
  return (stageId: string) => stageNameForApp(stageId, lists) ?? stageId;
}

/**
 * What a delete took and cleared, read once it is written: a Dashboard's Panels, the open Items it left in the Inbox
 * and the stages it cleared.
 */
export function removalOf(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  taken: { panels: readonly string[]; filedThere: readonly string[]; cleared: readonly { itemId: string; stageId: string }[] },
): Removal {
  const open = taken.filedThere.filter((id) => !!db.get(sql`SELECT 1 AS one FROM items WHERE tenant_id = ${tenantId} AND id = ${id} AND deleted_at IS NULL AND completed_at IS NULL`));
  const toInbox = itemsInTheInboxNow(db, tenantId, open);
  const name = stageNamer(db, tenantId, workspaceId);
  const labels = labelsOf(db, tenantId, taken.cleared.map((one) => one.itemId));
  return {
    panels: [...taken.panels],
    toInbox: labelsOf(db, tenantId, toInbox),
    toInboxCount: toInbox.length,
    stagesCleared: labels.map((item, at) => ({ item, stage: name(taken.cleared[at]!.stageId) })),
    stagesClearedCount: taken.cleared.length,
  };
}

/** The query a restore reads the Items its delete cleared a stage from by, on its own so a test can read its plan. */
export function itemsClearedByQuery(db: Db, tenantId: string, clearedBy: string) {
  return db
    .select({
      id: items.id,
      title: items.title,
      workspaceId: items.workspaceId,
      stageId: items.stageId,
      stageBeforeDelete: items.stageBeforeDelete,
      startedAt: items.startedAt,
      completedAt: items.completedAt,
      deletedAt: items.deletedAt,
    })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), eq(items.stageClearedBy, clearedBy)));
}

/**
 * Puts back each stage the delete `clearedBy`, made at `deletedAt`, cleared where nothing since says otherwise
 * (`stageComesBack`): the stage still a live one of its list and the one-flow rule letting the Item hold it with the
 * restored Panels back. An Item dismissed before the delete was cleared with the rest, so only a dismissal after it
 * counts. Then clears the record on every Item it named, in one statement. Answers what it put back and what it left.
 */
function stagesPutBack(tx: InATransaction, tenantId: string, clearedBy: string, deletedAt: string) {
  const back: { item: string; stage: string }[] = [];
  const left: string[] = [];
  const namers = new Map<string, ReturnType<typeof stageNamer>>();
  const livePerWorkspace = new Map<string, Set<string>>();
  for (const item of itemsClearedByQuery(tx, tenantId, clearedBy).all()) {
    const stageId = item.stageBeforeDelete;
    if (!livePerWorkspace.has(item.workspaceId)) {
      livePerWorkspace.set(item.workspaceId, new Set(listStageLists(tx, tenantId, item.workspaceId).flatMap((list) => list.stages.filter((stage) => !stage.deleted).map((stage) => stage.id))));
      namers.set(item.workspaceId, stageNamer(tx, tenantId, item.workspaceId));
    }
    if (stageId !== null && item.stageId === stageId) {
      // Given that same stage again since: it is back, with nothing to write.
      back.push({ item: itemLabel(item), stage: namers.get(item.workspaceId)!(stageId) });
      continue;
    }
    const live = stageId !== null && livePerWorkspace.get(item.workspaceId)!.has(stageId);
    const comesBack = stageComesBack({
      stageId: item.stageId,
      dismissed: item.deletedAt !== null && Date.parse(item.deletedAt) > Date.parse(deletedAt),
      closed: item.completedAt !== null,
      started: item.startedAt !== null,
      ruleAllows: live && stageFollowsOneFlow(tx, tenantId, item.workspaceId, item.id, stageId),
    });
    if (comesBack && stageId !== null) {
      tx.run(sql`UPDATE items SET stage_id = ${stageId} WHERE tenant_id = ${tenantId} AND id = ${item.id}`);
      back.push({ item: itemLabel(item), stage: namers.get(item.workspaceId)!(stageId) });
    } else {
      left.push(itemLabel(item));
    }
  }
  tx.run(sql`UPDATE items SET stage_before_delete = NULL, stage_cleared_by = NULL WHERE tenant_id = ${tenantId} AND stage_cleared_by = ${clearedBy}`);
  return {
    stagesBack: back.slice(0, MOST_NAMED_IN_A_REMOVAL),
    stagesBackCount: back.length,
    stagesLeft: left.slice(0, MOST_NAMED_IN_A_REMOVAL),
    stagesLeftCount: left.length,
  };
}

interface RestoredPanelFacts {
  id: string;
  name: string;
  kind: StoredPanelKind;
  stageListId: string | null;
}

/**
 * The filings of restored Panels that come off them: an Item filed since on a live Panel following another stage list
 * stays there (`comesOffTheRestored`). Read before the restore writes, so the live Panels are the other places alone.
 */
function filingsComingOff(db: Db, tenantId: string, restored: readonly RestoredPanelFacts[]) {
  const off: { itemId: string; panelId: string; item: string; panel: string; on: string }[] = [];
  for (const panel of restored) {
    const list = flowListOf(panel);
    if (list === null) continue;
    for (const itemId of itemsFiledOnPanels(db, tenantId, [panel.id])) {
      const others = panelsFiledOn(db, tenantId, itemId).filter((other) => other.id !== panel.id);
      if (!comesOffTheRestored(list, others.map(flowListOf))) continue;
      const other = others.find((one) => flowListOf(one) !== null && flowListOf(one) !== list)!;
      const row = db.get<{ title: string }>(sql`SELECT title FROM items WHERE tenant_id = ${tenantId} AND id = ${itemId}`);
      off.push({ itemId, panelId: panel.id, item: row ? itemLabel(row) : itemId, panel: panel.name, on: other.name });
    }
  }
  return off;
}

/** One stored Layout's rows under the indexes they are stored at, each with its Panels in order. */
function storedRowsWithIndexes(db: AccountDb, tenantId: string, layoutId: string): StoredRow[] {
  const rows = new Map<number, StoredRow>(listLayoutRows(db, tenantId, layoutId).map((row) => [row.rowIndex, { rowIndex: row.rowIndex, height: row.height, title: row.title, cells: [] }]));
  for (const cell of listPlacements(db, tenantId, layoutId)) {
    const row = rows.get(cell.rowIndex) ?? rows.set(cell.rowIndex, { rowIndex: cell.rowIndex, height: null, title: null, cells: [] }).get(cell.rowIndex)!;
    row.cells.push({ panelId: cell.panelId, span: cell.span });
  }
  return [...rows.values()];
}

/** The log line of a restore: under the Workspace it restored in, with the filings it took off, which a replay of where Items sat reads (`placement-then.ts`). */
function logged(commandRow: CommandRow, workspaceId: string, payload: object, takesOff: readonly { itemId: string; panelId: string }[]): CommandRow {
  return { ...commandRow, workspaceId, payload: JSON.stringify({ ...payload, takesOff: takesOff.map(({ itemId, panelId }) => ({ itemId, panelId })) }) };
}

/** `restore_panel`: a deleted Panel back on its Dashboard, in the row it sat in, with its filings and the stages its delete cleared. */
export function restorePanel(db: AccountDb, tenantId: string, cmd: CommandPayload<'restore_panel'>, commandRow: CommandRow): Restoral {
  const panel = db.get<{ dashboard_id: string; name: string; kind: StoredPanelKind; stage_list_id: string | null; deleted_at: string | null; deleted_place: string | null }>(
    sql`SELECT dashboard_id, name, kind, stage_list_id, deleted_at, deleted_place FROM panels WHERE tenant_id = ${tenantId} AND id = ${cmd.panelId}`,
  );
  if (!panel || panel.kind === 'text') throw new NothingToRestoreError(`no deleted Panel has the id ${cmd.panelId}`);
  const dashboard = db.get<{ workspace_id: string; name: string; deleted_at: string | null }>(
    sql`SELECT workspace_id, name, deleted_at FROM dashboards WHERE tenant_id = ${tenantId} AND id = ${panel.dashboard_id}`,
  );
  if (!dashboard) throw new NothingToRestoreError(`no deleted Panel has the id ${cmd.panelId}`);
  // Asked first: a Panel its Dashboard's delete took with it is still live, yet nowhere the person can see it.
  if (dashboard.deleted_at !== null) {
    throw new RestoreRefusedError(`the Panel ${quoted(panel.name)} ${panel.deleted_at === null ? 'is' : 'was'} on the Dashboard ${quoted(dashboard.name)}, which is deleted. Restore the Dashboard first, by its id ${panel.dashboard_id}`);
  }
  if (panel.deleted_at === null) throw new RestoreRefusedError(`the Panel ${quoted(panel.name)} is not deleted: it is there already`);
  if (!getWorkspace(db, tenantId, dashboard.workspace_id)) throw new RestoreRefusedError(`the Panel ${quoted(panel.name)} was in a Workspace that is deleted`);

  const name = panelNameForMove(panelNamesTaken(db, tenantId, panel.dashboard_id), panel.name);
  const place = deletedPlaceFrom(panel.deleted_place);
  const layout = layoutOfDashboard(db, tenantId, panel.dashboard_id);
  const restored = layout ? restoredRows(storedRowsWithIndexes(db, tenantId, layout.id), place, cmd.panelId) : null;
  const arrangement = layout && restored ? arrangementRows(tenantId, layout.id, restored.rows) : null;
  const off = filingsComingOff(db, tenantId, [{ id: cmd.panelId, name, kind: panel.kind, stageListId: panel.stage_list_id }]);

  let stages: ReturnType<typeof stagesPutBack> | undefined;
  db.transaction((tx) => {
    tx.update(panels)
      .set({ deletedAt: null, deletedPlace: null, name, foldedName: foldName(name) })
      .where(and(eq(panels.tenantId, tenantId), eq(panels.id, cmd.panelId)))
      .run();
    if (layout && arrangement) writeArrangement(tx, tenantId, layout.id, arrangement);
    for (const filing of off) {
      tx.delete(panelItems)
        .where(and(eq(panelItems.tenantId, tenantId), eq(panelItems.panelId, filing.panelId), eq(panelItems.itemId, filing.itemId)))
        .run();
    }
    stages = stagesPutBack(tx, tenantId, cmd.panelId, panel.deleted_at!);
    tx.insert(commands).values(logged(commandRow, dashboard.workspace_id, cmd, off)).run();
  });
  // A Dashboard nobody has arranged has no Layout: its Panels are drawn in the order they were made, so a delete keeps no
  // place there and a restore has none to tell.
  const went: RestoredPlace | undefined = restored?.place;
  return {
    name,
    ...(name !== panel.name ? { renamedFrom: panel.name } : {}),
    where: dashboard.name,
    ...(went ? { place: went } : {}),
    noRecord: layout !== null && place === null && stages!.stagesBackCount + stages!.stagesLeftCount === 0,
    ...stages!,
    offRestored: off.slice(0, MOST_NAMED_IN_A_REMOVAL).map(({ item, panel: from, on }) => ({ item, panel: from, on })),
    offRestoredCount: off.length,
  };
}

/** `restore_dashboard`: a deleted Dashboard back in its place among its Workspace's tabs, with its Panels, Layout, filings and the stages its delete cleared. */
export function restoreDashboard(db: AccountDb, tenantId: string, cmd: CommandPayload<'restore_dashboard'>, commandRow: CommandRow): Restoral {
  const dashboard = db.get<{ workspace_id: string; name: string; deleted_at: string | null }>(
    sql`SELECT workspace_id, name, deleted_at FROM dashboards WHERE tenant_id = ${tenantId} AND id = ${cmd.dashboardId}`,
  );
  if (!dashboard) throw new NothingToRestoreError(`no deleted Dashboard has the id ${cmd.dashboardId}`);
  if (dashboard.deleted_at === null) throw new RestoreRefusedError(`the Dashboard ${quoted(dashboard.name)} is not deleted: it is there already`);
  const workspace = getWorkspace(db, tenantId, dashboard.workspace_id);
  if (!workspace) throw new RestoreRefusedError(`the Dashboard ${quoted(dashboard.name)} was in a Workspace that is deleted`);

  const name = panelNameForMove(listDashboards(db, tenantId, dashboard.workspace_id), dashboard.name);
  const onIt = db.all<{ id: string; name: string; kind: StoredPanelKind; stage_list_id: string | null }>(
    sql`SELECT id, name, kind, stage_list_id FROM panels
         WHERE tenant_id = ${tenantId} AND dashboard_id = ${cmd.dashboardId} AND deleted_at IS NULL AND kind <> 'text'`,
  );
  const off = filingsComingOff(db, tenantId, onIt.map((one) => ({ id: one.id, name: one.name, kind: one.kind, stageListId: one.stage_list_id })));

  let stages: ReturnType<typeof stagesPutBack> | undefined;
  db.transaction((tx) => {
    tx.update(dashboards)
      .set({ deletedAt: null, name, foldedName: foldName(name) })
      .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.id, cmd.dashboardId)))
      .run();
    for (const filing of off) {
      tx.delete(panelItems)
        .where(and(eq(panelItems.tenantId, tenantId), eq(panelItems.panelId, filing.panelId), eq(panelItems.itemId, filing.itemId)))
        .run();
    }
    stages = stagesPutBack(tx, tenantId, cmd.dashboardId, dashboard.deleted_at!);
    tx.insert(commands).values(logged(commandRow, dashboard.workspace_id, cmd, off)).run();
  });
  return {
    name,
    ...(name !== dashboard.name ? { renamedFrom: dashboard.name } : {}),
    where: workspace.name,
    noRecord: false,
    ...stages!,
    offRestored: off.slice(0, MOST_NAMED_IN_A_REMOVAL).map(({ item, panel, on }) => ({ item, panel, on })),
    offRestoredCount: off.length,
  };
}

/** A Layout written whole, as `save_layout` writes it: its placements and rows replaced, in batches under the bound a statement takes. */
function writeArrangement(tx: InATransaction, tenantId: string, layoutId: string, arrangement: ReturnType<typeof arrangementRows>): void {
  tx.delete(panelPlacements).where(and(eq(panelPlacements.tenantId, tenantId), eq(panelPlacements.layoutId, layoutId))).run();
  tx.delete(layoutRows).where(and(eq(layoutRows.tenantId, tenantId), eq(layoutRows.layoutId, layoutId))).run();
  for (const batch of inBatchesOf(arrangement.rows, LAYOUT_ROW_VALUES_PER_ROW)) tx.insert(layoutRows).values(batch).run();
  for (const batch of inBatchesOf(arrangement.placements, PLACEMENT_VALUES_PER_ROW)) tx.insert(panelPlacements).values(batch).run();
}
