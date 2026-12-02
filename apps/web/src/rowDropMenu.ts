import {
  CHILDREN_ADDED_AT_ONCE,
  itemFromASource,
  itemLabel,
  stillOpen,
  workspaceIsDecided,
  type ChildRow,
  type Item,
  type WorkspaceSnapshot,
} from '@cockpit/shared';
import { refusesNesting } from './nestingAim';
import { lossesOf, stageLossLine } from './stageLoss';

/**
 * What a drop on a row, or a card on a board, asks ("Drag to nest: dropping a row on an Item always makes it a child, with no way to merge it instead",
 * issue 2113): which of *Child of* and *Merge into* this drop may take, by the rules *Move to…* already has, worked out
 * on the device from the held copy and pure. Nothing is sent until one is picked.
 */

export type DropEntry = 'inside' | 'merge';

/** A merge takes the Item merged into and these others, at most `CHILDREN_ADDED_AT_ONCE` Items in all (`merge_items`). */
export const MERGED_AT_ONCE = CHILDREN_ADDED_AT_ONCE - 1;
export const CANT_MERGE_SO_MANY = `Can't merge more than ${MERGED_AT_ONCE} Items into one at once`;

/**
 * The entries a drop of `carried` on `target` offers, in the order the menu shows them. A note waiting in every Inbox
 * belongs to no Workspace to hold anything, so it takes neither. Neither is offered where the target is inside a carried Item, however
 * deep. *Child of* is left out where any carried Item is already inside; *Merge into* where the target or any carried Item
 * finishes from a source, which the server refuses.
 */
export function dropEntries(d: { carried: readonly Item[]; target: Item; rows: readonly ChildRow[] }): DropEntry[] {
  const { carried, target, rows } = d;
  if (carried.length === 0 || !workspaceIsDecided(target)) return [];
  const ids = carried.map((item) => item.id);
  if (ids.includes(target.id)) return [];
  // Onto something inside a carried Item, a merge would move that Item's children, the target among them, into the target: neither is offered.
  if (refusesNesting(ids, target.id, rows)) return [];
  const inside = !rows.some((row) => row.parentId === target.id && ids.includes(row.childId));
  const merge = itemFromASource([...carried, target]) === undefined;
  return [...(inside ? ['inside' as const] : []), ...(merge ? ['merge' as const] : [])];
}

/** What the held copy says of a drop right now: the Items still open that it carries, the Item let go on and what it offers. */
export interface DropMenu {
  carried: Item[];
  target: Item;
  entries: DropEntry[];
  /** What going inside clears (*Putting Offsite inside Categorie: Natuur clears its stage Beslist.*), or null where it clears none. */
  stageLine: string | null;
}

/**
 * The menu a drop asks, worked out from `data`, or null where there is nothing to ask: no Item still open is carried,
 * the target is gone or finished, or no entry is left. Read again whenever the copy changes, so a menu left open while
 * another tab finishes an Item stops offering it.
 */
export function dropMenuFor(
  data: Pick<WorkspaceSnapshot, 'items' | 'children' | 'filings' | 'panels' | 'stageLists'> | undefined,
  letGo: { carried: readonly string[]; target: string },
): DropMenu | null {
  if (!data) return null;
  const byId = new Map(data.items.map((item) => [item.id, item]));
  const target = byId.get(letGo.target);
  if (!target || !stillOpen(target)) return null;
  const carried = letGo.carried.flatMap((id) => {
    const item = byId.get(id);
    return item && stillOpen(item) ? [item] : [];
  });
  const rows = data.children ?? [];
  const entries = dropEntries({ carried, target, rows });
  if (entries.length === 0) return null;
  const inside = new Set(rows.filter((row) => row.parentId === target.id).map((row) => row.childId));
  const losses = entries.includes('inside')
    ? lossesOf(data, carried.filter((item) => !inside.has(item.id)).map((item) => item.id), { kind: 'inside', parent: itemLabel(target) })
    : [];
  return { carried, target, entries, stageLine: stageLossLine(losses, { kind: 'inside', parent: itemLabel(target) }) };
}
