import { sql } from 'drizzle-orm';
import type { AccountDb } from './client.js';
import { settleOneFlow } from './one-flow.js';

type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];

/**
 * Item inside Item ("Brainstorming: an Item can't hold other Items", issue
 * 1825): `putInside` and `takeOut` write the rows of an Item parent, and the
 * walk and lookups below read Items as parents only.
 *
 * **A Panel is never a parent** ("Brainstorming: a Panel is an Item nobody can
 * open", issue 1846), and what is filed on it is read and written in
 * `panel_items` alone ("Brainstorming: Panels still carry a hidden Item each",
 * issue 1833). The Items older Panels were given ("Brainstorming: give every
 * Panel an Item and store filings as Item-in-Item relations", issue 1824) are
 * gone, with every row under them (`0118-panels-items-deleted`).
 */

/**
 * The counts of every Item holding this one, counted again after it was
 * finished, reopened, dismissed or restored - or written at all, which costs
 * one lookup by `item_children_tenant_child` where nothing holds it.
 */
export function recountHoldersOf(tx: InATransaction, tenantId: string, itemId: string): void {
  tx.run(sql`UPDATE items SET ${COUNTS}
              WHERE tenant_id = ${tenantId}
                AND id IN (SELECT parent_id FROM item_children
                            WHERE tenant_id = ${tenantId} AND child_id = ${itemId} AND deleted_at IS NULL)`);
}

/**
 * What an Item holds and how many of those are done: its live rows whose
 * Item is not dismissed, as `0109-panels-become-items` counts them.
 */
const COUNTS = sql.raw(`
  children_count = (SELECT count(*) FROM item_children c JOIN items k ON k.id = c.child_id
                     WHERE c.tenant_id = items.tenant_id AND c.parent_id = items.id
                       AND c.deleted_at IS NULL AND k.deleted_at IS NULL),
  children_done = (SELECT count(*) FROM item_children c JOIN items k ON k.id = c.child_id
                    WHERE c.tenant_id = items.tenant_id AND c.parent_id = items.id
                      AND c.deleted_at IS NULL AND k.deleted_at IS NULL AND k.completed_at IS NOT NULL)`);

/**
 * Items put inside an Item at the end of its order ("Brainstorming: an Item
 * can't hold other Items", issue 1825), in the transaction of `add_children`:
 * one already inside it keeps its place, one taken out before comes back, and
 * the parent's counts are counted again. A Panel is no parent: filing is its
 * own change. `mergedFrom` marks each link made or brought back as coming from
 * that merged Item ("Merge: an Item merged into another…", issue 2090), which
 * its Undo takes out again; one already inside keeps its own link, unmarked.
 */
export function putInside(
  tx: InATransaction,
  tenantId: string,
  parentId: string,
  childIds: readonly string[],
  at: string,
  mergedFrom: string | null = null,
): void {
  const last = tx.get<{ last: number | null }>(sql`SELECT max(position) AS last FROM item_children
                                                    WHERE tenant_id = ${tenantId} AND parent_id = ${parentId}
                                                      AND deleted_at IS NULL`);
  let position = (last?.last ?? -1) + 1;
  for (const childId of childIds) {
    tx.run(sql`INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at, merged_from_id)
                VALUES (${tenantId}, ${parentId}, ${childId}, ${position}, ${at}, ${mergedFrom})
                ON CONFLICT (parent_id, child_id) DO UPDATE SET
                  position = excluded.position, created_at = excluded.created_at, deleted_at = NULL,
                  merged_from_id = excluded.merged_from_id
                WHERE item_children.deleted_at IS NOT NULL`);
    position += 1;
  }
  recount(tx, tenantId, parentId);
  // A child has no stage ("One flow per Item", issue 1991): going inside clears it, in this same change.
  settleOneFlow(tx, tenantId, childIds);
}

/**
 * Why an order is not this parent's arrangement afterwards, or null when it is
 * ("Drag to nest in Panels and the Inbox", issue 1857): it names every open or
 * recently finished child the parent holds plus the Items arriving, and
 * nothing else - bar a child finished at or before `finishedAfter`, which no
 * up-to-date read carries and so may be left out, as a Panel's order may
 * (issue 1435). An Item arriving is never left out.
 */
export function orderIsNotOfTheParent(
  db: AccountDb,
  tenantId: string,
  parentId: string,
  arriving: readonly string[],
  order: readonly string[],
  finishedAfter: string,
): string | null {
  const held = db.all<{ child_id: string; completed_at: string | null }>(
    sql`SELECT c.child_id, k.completed_at FROM item_children c JOIN items k ON k.id = c.child_id
         WHERE c.tenant_id = ${tenantId} AND c.parent_id = ${parentId}
           AND c.deleted_at IS NULL AND k.deleted_at IS NULL`,
  );
  const expected = new Set([...held.map((row) => row.child_id), ...arriving]);
  const mayLeaveOut = new Set(
    held.filter((row) => row.completed_at !== null && row.completed_at <= finishedAfter).map((row) => row.child_id),
  );
  const named = new Set(order);
  const sameItems =
    order.every((id) => expected.has(id)) &&
    [...expected].every((id) => named.has(id) || (!arriving.includes(id) && mayLeaveOut.has(id)));
  return sameItems ? null : 'this item changed while you were looking at it: try the move again';
}

/**
 * A parent's children put in the order given, whole: each one named takes the
 * place it has in the order, one taken out before comes back, and the parent's
 * counts are counted again. A child the order leaves out keeps its place
 * among the rest, renumbered with them so no two share a position.
 */
export function writeChildrenInOrder(
  tx: InATransaction,
  tenantId: string,
  parentId: string,
  order: readonly string[],
  at: string,
): void {
  const named = new Set(order);
  const held = tx.all<{ child_id: string }>(sql`SELECT child_id FROM item_children
                WHERE tenant_id = ${tenantId} AND parent_id = ${parentId} AND deleted_at IS NULL
                ORDER BY position, created_at`);
  // Each slot a left-out child holds stays its; the order fills the others in turn, and runs on after them.
  const queue = [...order];
  const arranged = held.map((row) => (named.has(row.child_id) ? queue.shift()! : row.child_id));
  arranged.push(...queue);
  arranged.forEach((childId, position) => {
    tx.run(sql`INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at)
                VALUES (${tenantId}, ${parentId}, ${childId}, ${position}, ${at})
                ON CONFLICT (parent_id, child_id) DO UPDATE SET
                  position = excluded.position,
                  created_at = CASE WHEN item_children.deleted_at IS NULL THEN item_children.created_at
                                    ELSE excluded.created_at END,
                  -- A link brought back here is put inside by a person, not by a Merge.
                  merged_from_id = CASE WHEN item_children.deleted_at IS NULL THEN item_children.merged_from_id
                                        ELSE NULL END,
                  deleted_at = NULL`);
  });
  recount(tx, tenantId, parentId);
  settleOneFlow(tx, tenantId, order);
}

/**
 * The links a Merge put inside this parent from one merged Item taken out again, by its Undo ("Merge: an Item merged
 * into another…", issue 2090), and the parent counted again. A link the parent had of its own is never marked, so stays.
 */
export function takeOutWhatAMergeGave(tx: InATransaction, tenantId: string, parentId: string, mergedFromId: string, at: string): void {
  tx.run(sql`UPDATE item_children SET deleted_at = ${at}
              WHERE tenant_id = ${tenantId} AND parent_id = ${parentId} AND deleted_at IS NULL
                AND merged_from_id = ${mergedFromId}`);
  recount(tx, tenantId, parentId);
}

/** One Item taken out of one parent, which keeps the places of the rest, and the parent counted again. */
export function takeOut(tx: InATransaction, tenantId: string, parentId: string, childId: string, at: string): void {
  tx.run(sql`UPDATE item_children SET deleted_at = ${at}
              WHERE tenant_id = ${tenantId} AND parent_id = ${parentId} AND child_id = ${childId}
                AND deleted_at IS NULL`);
  recount(tx, tenantId, parentId);
}

/**
 * Which of these Items the parent already sits inside, however deep: putting
 * one of them in it would make an Item its own ancestor. Walks up from the
 * parent by `item_children_tenant_child`, one row per level, through Items
 * alone: a Panel is never a parent (issue 1846).
 */
export function ancestorsAmong(db: AccountDb, tenantId: string, parentId: string, childIds: readonly string[]): string[] {
  if (childIds.length === 0) return [];
  const candidates = sql.join(
    childIds.map((id) => sql`${id}`),
    sql`, `,
  );
  return db
    .all<{ id: string }>(sql`WITH RECURSIVE up(id) AS (
                               SELECT ${parentId}
                               UNION
                               SELECT c.parent_id FROM item_children c JOIN up ON c.child_id = up.id
                                WHERE c.tenant_id = ${tenantId} AND c.deleted_at IS NULL)
                             SELECT id FROM up WHERE id IN (${candidates})`)
    .map((row) => row.id);
}

/** Whether a live row has this Item inside that one: what a take-out needs to find to change anything. */
export function isInside(db: AccountDb, tenantId: string, parentId: string, childId: string): boolean {
  return (
    db.get<{ one: number }>(sql`SELECT 1 AS one FROM item_children
                                 WHERE tenant_id = ${tenantId} AND parent_id = ${parentId} AND child_id = ${childId}
                                   AND deleted_at IS NULL`) !== undefined
  );
}

function recount(tx: InATransaction, tenantId: string, itemId: string): void {
  tx.run(sql`UPDATE items SET ${COUNTS} WHERE tenant_id = ${tenantId} AND id = ${itemId}`);
}

/**
 * The Panels any of these Items is filed on, each once, in the order they are
 * met: where a Merge files the Item it makes ("Brainstorming: related loose
 * notes can't be brought together", issue 1826).
 */
export function panelsHeldBy(db: AccountDb, tenantId: string, itemIds: readonly string[]): string[] {
  const found: string[] = [];
  for (const itemId of itemIds) {
    const rows = db.all<{ panel_id: string }>(
      sql`SELECT panel_id FROM panel_items WHERE tenant_id = ${tenantId} AND item_id = ${itemId} ORDER BY created_at, panel_id`,
    );
    for (const row of rows) if (!found.includes(row.panel_id)) found.push(row.panel_id);
  }
  return found;
}

/**
 * The Items that hold any of these, each once: a Merge's Item goes inside every
 * one its originals were inside, and is filed where they were filed
 * (`panelsHeldBy`).
 */
export function itemParentsHolding(db: AccountDb, tenantId: string, itemIds: readonly string[]): string[] {
  const found: string[] = [];
  for (const itemId of itemIds) {
    const rows = db.all<{ parent_id: string }>(
      sql`SELECT c.parent_id FROM item_children c JOIN items p ON p.id = c.parent_id
           WHERE c.tenant_id = ${tenantId} AND c.child_id = ${itemId} AND c.deleted_at IS NULL
             AND p.deleted_at IS NULL
           ORDER BY c.created_at, c.parent_id`,
    );
    for (const row of rows) if (!found.includes(row.parent_id)) found.push(row.parent_id);
  }
  return found;
}

/**
 * Every Item a live row has this one inside, a dismissed one included: what a
 * move to the Inbox takes it out of, so bringing such a parent back cannot take
 * it out of the Inbox again.
 */
export function everyItemHolding(db: AccountDb, tenantId: string, itemId: string): string[] {
  return db
    .all<{ parent_id: string }>(
      sql`SELECT DISTINCT c.parent_id FROM item_children c
           WHERE c.tenant_id = ${tenantId} AND c.child_id = ${itemId} AND c.deleted_at IS NULL`,
    )
    .map((row) => row.parent_id);
}

/**
 * The live Items the given Items hold, each once, in the order held: what a
 * Merge hands to the Item that replaces them, so their children are not left
 * held by nothing.
 */
export function itemChildrenHeldBy(db: AccountDb, tenantId: string, parentIds: readonly string[]): string[] {
  const found: string[] = [];
  for (const parentId of parentIds) {
    const rows = db.all<{ child_id: string }>(
      sql`SELECT c.child_id FROM item_children c JOIN items k ON k.id = c.child_id
           WHERE c.tenant_id = ${tenantId} AND c.parent_id = ${parentId} AND c.deleted_at IS NULL
             AND k.deleted_at IS NULL
           ORDER BY c.created_at, c.child_id`,
    );
    for (const row of rows) if (!found.includes(row.child_id)) found.push(row.child_id);
  }
  return found;
}
