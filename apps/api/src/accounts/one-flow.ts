import { sql } from 'drizzle-orm';
import { flowListOf, itemLabel, listHoldingStage, offeredListIdsOf, oneFlowClears, reopenLanding, secondListRefusal, stageRefusal, type FlowPanel, type Item, type OneFlowFacts, type StoredPanelKind } from '@cockpit/shared';
import type { AccountDb } from './client.js';
import { StagesRefusedError, listStageLists } from './stages.js';

type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];
type Db = AccountDb | InATransaction;

/**
 * The store's half of the one-flow rule ("One flow per Item: a child keeps a
 * stage it doesn't follow on the board", issue 1991): the answer itself is
 * `oneFlowClears` and `stageRefusal` in the shared package, and this reads the
 * facts they ask for - the Items an Item is inside, the lists its live Panels
 * offer, the list holding its stage - from the account's own tables.
 */

/** The labels of the Items an Item is inside, the one it was put inside first coming first. */
function parentsOf(db: Db, tenantId: string, itemId: string): string[] {
  return db
    .all<{ title: string }>(
      sql`SELECT p.title FROM item_children c JOIN items p ON p.id = c.parent_id AND p.tenant_id = c.tenant_id
           WHERE c.tenant_id = ${tenantId} AND c.child_id = ${itemId} AND c.deleted_at IS NULL
           ORDER BY c.created_at, c.parent_id`,
    )
    .map((row) => itemLabel(row));
}

/** The stage lists the live Panels an Item is filed on offer. */
function offeredListIdsFor(db: Db, tenantId: string, itemId: string): string[] {
  const filedOn = db.all<{ kind: StoredPanelKind; stage_list_id: string | null }>(
    sql`SELECT p.kind, p.stage_list_id FROM panel_items f
          JOIN panels p ON p.id = f.panel_id AND p.tenant_id = f.tenant_id
          JOIN dashboards d ON d.id = p.dashboard_id AND d.tenant_id = p.tenant_id
         WHERE f.tenant_id = ${tenantId} AND f.item_id = ${itemId}
           AND p.deleted_at IS NULL AND d.deleted_at IS NULL`,
  );
  return offeredListIdsOf(filedOn.map((panel) => ({ kind: panel.kind, stageListId: panel.stage_list_id })));
}

/** The facts of one Item and one stage, as the account holds them now. */
function factsOf(db: Db, tenantId: string, workspaceId: string, itemId: string, stageId: string): OneFlowFacts {
  return {
    stageId,
    stageListId: listHoldingStage(stageId, listStageLists(db, tenantId, workspaceId)),
    parents: parentsOf(db, tenantId, itemId),
    offeredListIds: offeredListIdsFor(db, tenantId, itemId),
  };
}

/**
 * Where a closed Item is reopened ("Item status: a closed Item keeps the stage it left from…", issue 2136): the step it
 * names where that is live and one of its Panels offers it, else the first live step of the list they offer where it had been
 * started, else plain In progress or To do (`reopenLanding`). Reads the Item's own filings and its Workspace's lists, bounded
 * by the Panels it is on. A stage stored on a row closed before closing cleared it is never read: `item` is judged by its
 * start time alone.
 */
export function reopenedAt(db: Db, tenantId: string, item: Pick<Item, 'id' | 'workspaceId' | 'startedAt'>, named: string | undefined) {
  return reopenLanding({
    started: item.startedAt !== null,
    named,
    lists: listStageLists(db, tenantId, item.workspaceId),
    offeredListIds: offeredListIdsFor(db, tenantId, item.id),
    inside: parentsOf(db, tenantId, item.id).length > 0,
  });
}

/**
 * Clears the stage of every one of these Items the rule says it may not keep.
 * Called inside the transaction of each change that puts an Item inside
 * another or takes it off a Panel, after its writes, with the Items the change
 * touched: the clearing is part of the change, so one Undo of it, and the stage
 * set again, puts it back.
 *
 * **A Panel's or Dashboard's delete names itself as `clearedBy`**, and each Item
 * keeps the stage it cleared and that id (`items.stage_before_delete`,
 * `stage_cleared_by`), which its restore reads back ("MCP structure tools: a Panel
 * or Dashboard deleted over MCP can't be put back…", issue 2317). Answers the
 * stages it cleared.
 */
export function settleOneFlow(tx: Db, tenantId: string, itemIds: readonly string[], clearedBy?: string): { itemId: string; stageId: string }[] {
  const cleared: { itemId: string; stageId: string }[] = [];
  for (const itemId of new Set(itemIds)) {
    const item = tx.get<{ workspace_id: string; stage_id: string | null }>(
      sql`SELECT workspace_id, stage_id FROM items WHERE tenant_id = ${tenantId} AND id = ${itemId}`,
    );
    if (!item?.stage_id) continue;
    if (!oneFlowClears(factsOf(tx, tenantId, item.workspace_id, itemId, item.stage_id))) continue;
    if (clearedBy === undefined) {
      tx.run(sql`UPDATE items SET stage_id = NULL WHERE tenant_id = ${tenantId} AND id = ${itemId}`);
    } else {
      tx.run(sql`UPDATE items SET stage_id = NULL, stage_before_delete = ${item.stage_id}, stage_cleared_by = ${clearedBy} WHERE tenant_id = ${tenantId} AND id = ${itemId}`);
    }
    cleared.push({ itemId, stageId: item.stage_id });
  }
  return cleared;
}

/** Whether the one-flow rule lets an Item hold this stage, as the account holds it now: offered by a live Panel it is on, and inside no other Item. */
export function stageFollowsOneFlow(db: Db, tenantId: string, workspaceId: string, itemId: string, stageId: string): boolean {
  return !oneFlowClears(factsOf(db, tenantId, workspaceId, itemId, stageId));
}

/** Every Item filed on any of these Panels, each once: who a Panel's going or changing may leave without a stage. */
export function itemsFiledOnPanels(db: Db, tenantId: string, panelIds: readonly string[]): string[] {
  if (panelIds.length === 0) return [];
  const ids = sql.join(panelIds.map((id) => sql`${id}`), sql`, `);
  return db
    .all<{ item_id: string }>(sql`SELECT DISTINCT item_id FROM panel_items WHERE tenant_id = ${tenantId} AND panel_id IN (${ids})`)
    .map((row) => row.item_id);
}

/**
 * Refuses a stage on an Item the rule says may not hold it: one inside another
 * Item, or one no Panel it is filed on offers. The reason names the parent, so
 * an agent can pass it on.
 */
export function refuseUnlessStageFollowsOneFlow(db: Db, tenantId: string, item: { id: string; title: string; workspaceId: string }, stageId: string): void {
  const refusal = stageRefusal(itemLabel(item), factsOf(db, tenantId, item.workspaceId, item.id, stageId));
  if (refusal) throw new StagesRefusedError(refusal);
}

/** The live Panels an Item is filed on, on live Dashboards, the one it was filed on first coming first. */
export function panelsFiledOn(db: Db, tenantId: string, itemId: string): FlowPanel[] {
  return db
    .all<{ id: string; name: string; kind: StoredPanelKind; stage_list_id: string | null }>(
      sql`SELECT p.id, p.name, p.kind, p.stage_list_id FROM panel_items f
            JOIN panels p ON p.id = f.panel_id AND p.tenant_id = f.tenant_id
            JOIN dashboards d ON d.id = p.dashboard_id AND d.tenant_id = p.tenant_id
           WHERE f.tenant_id = ${tenantId} AND f.item_id = ${itemId}
             AND p.deleted_at IS NULL AND d.deleted_at IS NULL
           ORDER BY f.created_at, p.id`,
    )
    .map((row) => ({ id: row.id, name: row.name, kind: row.kind, stageListId: row.stage_list_id }));
}

/**
 * Why filing an Item on these Panels would put it on staged Panels of two lists,
 * or null where it would not ("One flow per Item", issue 1992). `leaving` are
 * the Panels the same change takes it off: `'every'` one it is on, or those named.
 */
export function secondListReason(
  db: Db,
  tenantId: string,
  item: { id: string; title: string },
  arriving: readonly FlowPanel[],
  leaving: 'every' | readonly string[],
): string | null {
  const held = leaving === 'every' ? [] : panelsFiledOn(db, tenantId, item.id).filter((panel) => !leaving.includes(panel.id));
  return secondListRefusal(itemLabel(item), held, arriving);
}

/** Refuses whole a filing that would put an Item on two lists, with the reason. */
export function refuseASecondList(
  db: Db,
  tenantId: string,
  item: { id: string; title: string },
  arriving: readonly FlowPanel[],
  leaving: 'every' | readonly string[],
): void {
  const reason = secondListReason(db, tenantId, item, arriving, leaving);
  if (reason) throw new StagesRefusedError(reason);
}

/** A filing a Panel's new stage list leaves the Item on two lists with: the Item, and the other Panel it is on. */
export interface FilingOffTheList {
  itemId: string;
  label: string;
  panelId: string;
  panelName: string;
}

/**
 * The filings giving `panelId` the list `listId` would leave on a second list:
 * each Item filed on the Panel that is also on a staged Panel following another
 * list ("One flow per Item", issue 1992). None where the Panel is to have no list.
 */
export function filingsOffTheList(db: Db, tenantId: string, panelId: string, listId: string | null): FilingOffTheList[] {
  if (listId === null) return [];
  return itemsFiledOnPanels(db, tenantId, [panelId]).flatMap((itemId) => {
    const item = db.get<{ title: string }>(sql`SELECT title FROM items WHERE tenant_id = ${tenantId} AND id = ${itemId}`);
    if (!item) return [];
    return panelsFiledOn(db, tenantId, itemId)
      .filter((other) => other.id !== panelId && flowListOf(other) !== null && flowListOf(other) !== listId)
      .map((other) => ({ itemId, label: itemLabel(item), panelId: other.id, panelName: other.name }));
  });
}

/**
 * The filings to take off for this save, or a refusal where one is left unnamed:
 * the change names the filings it takes off, as put-inside names what it leaves,
 * so the store never takes one off the person did not see.
 */
export function filingsTheSaveTakesOff(
  db: Db,
  tenantId: string,
  panel: { id: string; name: string },
  listId: string | null,
  named: readonly { itemId: string; panelId: string }[],
): FilingOffTheList[] {
  const offenders = filingsOffTheList(db, tenantId, panel.id, listId);
  const unnamed = offenders.find((filing) => !named.some((one) => one.itemId === filing.itemId && one.panelId === filing.panelId));
  if (unnamed) {
    throw new StagesRefusedError(`${unnamed.label} is also on ${unnamed.panelName}, which follows other stages than ${panel.name} would. Take it off ${unnamed.panelName} first.`);
  }
  return offenders;
}
