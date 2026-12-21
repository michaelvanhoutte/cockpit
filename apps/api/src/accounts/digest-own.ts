import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { inGroupsOf } from '../domain/attachments.js';
import type { AccountDb } from './client.js';

/**
 * Whether a story is still the digest's ("Reading digest: unread stories pile up and disturb filing suggestions…", issue 2448): its
 * Item is on the Panel the digest put it on and nowhere else, which is no other live Panel, no live whiteboard and no live Item.
 * **The one rule**, as SQL so every read can ask it in its own query: the filing suggestions and the Items they offer, the Panels'
 * newest titles and headings, the similar notes, the duplicate marks and the backfill read leave a story it holds out, and the 5 days
 * (`dismissOldStories`, `digest-stories.ts`) dismiss only such stories. An ordinary Item is never one, whatever Panel it is on.
 *
 * The same places a move is worked out from for the next choice (`tasteForTheChoice`), so what teaches is what takes part. Where the
 * placed Panel is gone, or the Item was taken off it, the story is no longer the digest's: it is in the Inbox or somewhere else.
 * Nothing is stored: a story moved back is the digest's again with its first day unchanged, and a change to the Item is a change to
 * what this reads.
 */

/** The condition, over a `digest_stories` row named `story`. Every inner name begins with `own_`, so it can sit inside any query. */
export function stillTheDigestsOwn(story: string): string {
  return `${story}.item_id IS NOT NULL AND ${story}.placed_panel_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM panel_items own_on JOIN panels own_panel ON own_panel.id = own_on.panel_id JOIN dashboards own_board ON own_board.id = own_panel.dashboard_id
       WHERE own_on.tenant_id = ${story}.tenant_id AND own_on.item_id = ${story}.item_id AND own_on.panel_id = ${story}.placed_panel_id
         AND own_panel.deleted_at IS NULL AND own_board.deleted_at IS NULL)
    AND NOT EXISTS (
      SELECT 1 FROM panel_items own_else JOIN panels own_other ON own_other.id = own_else.panel_id JOIN dashboards own_dash ON own_dash.id = own_other.dashboard_id
       WHERE own_else.tenant_id = ${story}.tenant_id AND own_else.item_id = ${story}.item_id AND own_else.panel_id <> ${story}.placed_panel_id
         AND own_other.deleted_at IS NULL AND own_other.kind <> 'text' AND own_dash.deleted_at IS NULL)
    AND NOT EXISTS (
      SELECT 1 FROM board_cards own_card JOIN panels own_whiteboard ON own_whiteboard.id = own_card.panel_id JOIN dashboards own_wall ON own_wall.id = own_whiteboard.dashboard_id
       WHERE own_card.tenant_id = ${story}.tenant_id AND own_card.item_id = ${story}.item_id AND own_card.deleted_at IS NULL
         AND own_whiteboard.deleted_at IS NULL AND own_whiteboard.kind = 'whiteboard' AND own_wall.deleted_at IS NULL)
    AND NOT EXISTS (
      SELECT 1 FROM item_children own_inside JOIN items own_parent ON own_parent.id = own_inside.parent_id
       WHERE own_inside.tenant_id = ${story}.tenant_id AND own_inside.child_id = ${story}.item_id AND own_inside.deleted_at IS NULL AND own_parent.deleted_at IS NULL)`;
}

/** True for an Item that is a story the digest still holds, to put in a `where`; `itemId` is the column or expression naming the Item. */
export function isStillTheDigests(itemId: SQLWrapper): SQL {
  return sql`EXISTS (SELECT 1 FROM digest_stories own_story WHERE own_story.item_id = ${itemId} AND ${sql.raw(stillTheDigestsOwn('own_story'))})`;
}

/** The opposite, for a read that leaves them out. */
export function isNotStillTheDigests(itemId: SQLWrapper): SQL {
  return sql`NOT ${isStillTheDigests(itemId)}`;
}

/** The commands that can take a story off the Panel the digest put it on, or put it somewhere else, and so name the Items they move. */
const MOVES = new Set(['move_item_to_panel', 'add_item_to_panel', 'remove_item_from_panel', 'add_children', 'put_inside', 'place_card', 'combine_under_new_parent']);

/** The Items a change names, where it is one that can move them. */
export function itemsAMoveNames(name: string, payload: object): string[] {
  if (!MOVES.has(name)) return [];
  const named = payload as { itemId?: unknown; childIds?: unknown };
  const ids: unknown[] = [named.itemId, ...(Array.isArray(named.childIds) ? named.childIds : [])];
  return ids.filter((id): id is string => typeof id === 'string');
}

/** A list in groups the store can bind in one query. */
const GROUP = 90;
const list = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}`), sql`, `);

/** Of these Items, the ones that are stories the digest still holds. */
export function ownAmong(db: AccountDb, tenantId: string, ids: readonly string[]): string[] {
  const own: string[] = [];
  for (const group of inGroupsOf(ids, GROUP)) {
    own.push(
      ...db
        .all<{ id: string }>(sql`SELECT s.item_id AS id FROM digest_stories s WHERE s.tenant_id = ${tenantId} AND s.item_id IN (${list(group)}) AND ${sql.raw(stillTheDigestsOwn('s'))}`)
        .map((row) => row.id),
    );
  }
  return own;
}

/**
 * The stories the digest still holds that a change takes out of its hold: the Items a move names, and for deleting a Panel or a Dashboard
 * the stories it put there, which leave without being named. Asked before the change is made.
 */
export function storiesAChangeMayRelease(db: AccountDb, tenantId: string, name: string, payload: object): string[] {
  const held = (where: SQL): string[] =>
    db
      .all<{ id: string }>(sql`SELECT s.item_id AS id FROM digest_stories s JOIN items i ON i.id = s.item_id WHERE s.tenant_id = ${tenantId} AND i.deleted_at IS NULL AND i.completed_at IS NULL AND ${where} AND ${sql.raw(stillTheDigestsOwn('s'))}`)
      .map((row) => row.id);
  const named = payload as { panelId?: unknown; dashboardId?: unknown };
  if (name === 'delete_panel' && typeof named.panelId === 'string') return held(sql`s.placed_panel_id = ${named.panelId}`);
  if (name === 'delete_dashboard' && typeof named.dashboardId === 'string') {
    return held(sql`s.placed_panel_id IN (SELECT id FROM panels WHERE tenant_id = ${tenantId} AND dashboard_id = ${named.dashboardId})`);
  }
  return ownAmong(db, tenantId, itemsAMoveNames(name, payload));
}

/** Of these Items, the ones nothing has read for what they mean yet. */
export function unreadAmong(db: AccountDb, tenantId: string, ids: readonly string[]): string[] {
  const read = new Set<string>();
  for (const group of inGroupsOf(ids, GROUP)) {
    for (const row of db.all<{ id: string }>(sql`SELECT item_id AS id FROM item_meanings WHERE tenant_id = ${tenantId} AND item_id IN (${list(group)}) AND json_array_length(reading) > 0`)) read.add(row.id);
  }
  return ids.filter((id) => !read.has(id));
}
