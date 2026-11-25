import { sql } from 'drizzle-orm';
import { itemLabel, listHoldingStage, offeredListIdsOf, oneFlowClears, stageRefusal, type OneFlowFacts, type StoredPanelKind } from '@cockpit/shared';
import type { AccountDb } from './client.js';
import { StagesRefusedError, listStageLists } from './stages.js';

type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];
type Db = AccountDb | InATransaction;

/**
 * The store's half of the one-flow rule ("One flow per Item: a child keeps a
 * stage it doesn't follow on the board", issue 1991): the answer itself is
 * `oneFlowClears` and `stageRefusal` in the shared package, and this reads the
 * facts they ask for - the live, unfinished Items an Item is inside (the parents the board draws it under), the lists its live Panels
 * offer, the list holding its stage - from the account's own tables.
 */

/** The facts of one Item and one stage, as the account holds them now. */
function factsOf(db: Db, tenantId: string, workspaceId: string, itemId: string, stageId: string): OneFlowFacts {
  const parents = db
    .all<{ title: string }>(
      sql`SELECT p.title FROM item_children c JOIN items p ON p.id = c.parent_id AND p.tenant_id = c.tenant_id
           WHERE c.tenant_id = ${tenantId} AND c.child_id = ${itemId} AND c.deleted_at IS NULL
             AND p.deleted_at IS NULL AND p.completed_at IS NULL
           ORDER BY c.created_at, c.parent_id`,
    )
    .map((row) => itemLabel(row));
  const filedOn = db.all<{ kind: StoredPanelKind; stage_list_id: string | null }>(
    sql`SELECT p.kind, p.stage_list_id FROM panel_items f
          JOIN panels p ON p.id = f.panel_id AND p.tenant_id = f.tenant_id
          JOIN dashboards d ON d.id = p.dashboard_id AND d.tenant_id = p.tenant_id
         WHERE f.tenant_id = ${tenantId} AND f.item_id = ${itemId}
           AND p.deleted_at IS NULL AND d.deleted_at IS NULL`,
  );
  return {
    stageId,
    stageListId: listHoldingStage(stageId, listStageLists(db, tenantId, workspaceId)),
    parents,
    offeredListIds: offeredListIdsOf(filedOn.map((panel) => ({ kind: panel.kind, stageListId: panel.stage_list_id }))),
  };
}

/**
 * Clears the stage of every one of these Items the rule says it may not keep.
 * Called inside the transaction of each change that puts an Item inside
 * another or takes it off a Panel, after its writes, with the Items the change
 * touched: the clearing is part of the change, so one Undo of it, and the stage
 * set again, puts it back.
 */
export function settleOneFlow(tx: Db, tenantId: string, itemIds: readonly string[]): void {
  for (const itemId of new Set(itemIds)) {
    const item = tx.get<{ workspace_id: string; stage_id: string | null }>(
      sql`SELECT workspace_id, stage_id FROM items WHERE tenant_id = ${tenantId} AND id = ${itemId}`,
    );
    if (!item?.stage_id) continue;
    if (!oneFlowClears(factsOf(tx, tenantId, item.workspace_id, itemId, item.stage_id))) continue;
    tx.run(sql`UPDATE items SET stage_id = NULL WHERE tenant_id = ${tenantId} AND id = ${itemId}`);
  }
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
