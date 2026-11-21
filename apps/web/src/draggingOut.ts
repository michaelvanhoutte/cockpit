import { ancestorIdsOf, itemLabel, uuidv7, type ChildRow, type Item } from '@cockpit/shared';
import { refusalFrom, type CommandArgs } from './api/queries';
import type { Undoable } from './undo';
import { putCardsBackAfter } from './whiteboardQuestion';

/**
 * Taking a child out of its parent: the menu's *Take out of…* (`HeldRows`) and a drag out onto the Inbox's rows
 * ("Drag to nest in Panels and the Inbox", issue 1859), one change for both. It leaves the parent alone and the Item
 * wherever else it is, which is the Inbox where it has no other home. Fetched with the first of them rather than
 * carried in the initial bundle.
 */
export function takeOutOffering(
  d: { workspaceId: string; send: (change: CommandArgs) => Promise<unknown>; offerToUndo: (change: Undoable) => void },
  /** The parent, or its id where the copy no longer holds it. */
  parent: Item | string,
  item: Item,
): Promise<unknown> {
  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: d.workspaceId });
  const parentId = typeof parent === 'string' ? parent : parent.id;
  const answer = d.send({ name: 'remove_child', payload: { ...envelope(), parentId, childId: item.id } });
  d.offerToUndo({
    what: `“${itemLabel(item)}” taken out of ${typeof parent === 'string' ? 'its parent' : itemLabel(parent)}`,
    unlessRefused: answer,
    // Then any cards *Take off both* took with it, as it went to the Inbox.
    undo: putCardsBackAfter(d.send, d.workspaceId, [answer], () =>
      d.send({ name: 'add_children', payload: { ...envelope(), parentId, childIds: [item.id] } }),
    ),
  });
  return answer;
}

/**
 * A child let go among a list's rows, out of the parent it was picked up in ("Drag to nest in Panels and the Inbox",
 * issue 1859), decided here rather than in the initial bundle. In the Inbox it is taken out of that parent only. On a
 * Panel it is filed at the gap and taken out in one change, without asking where the parent is one of the list's own
 * rows (or inside one, however deep) or the keys say; on another Panel it is asked, since leaving it inside as well is
 * a fair answer too.
 */
export function droppedOutOf(
  d: {
    panelId: string | null;
    workspaceId: string;
    send: (change: CommandArgs) => Promise<unknown>;
    offerToUndo: (change: Undoable) => void;
    /** The list's own top-level rows. */
    rows: readonly { id: string }[];
    held: { items: readonly Item[]; children?: readonly ChildRow[] | undefined } | undefined;
    add: (item: Item, panelId: string, at: number) => void;
    /** `ItemList`'s own move, its Workspace and the Panel it leaves left to it. */
    move: (item: Item, panelId: string, at: number, intoWorkspace: undefined, leaving: undefined, outOf: readonly string[]) => void;
    ask: (asking: { item: Item; at: number; from: null; outOf: string }) => void;
    /** A refusal to say above the rows, or null to clear the last one. */
    failed: (failure: { itemId: string; why: string } | null) => void;
  },
  child: Item,
  parentId: string,
  keys: { move: boolean; add: boolean },
  at: number,
): void {
  const parent = d.held?.items.find((one) => one.id === parentId);
  const { panelId } = d;
  if (panelId === null) {
    // By id, so a parent this copy no longer holds is still left; the failure is said above the rows.
    d.failed(null);
    takeOutOffering(d, parent ?? parentId, child).catch((error: unknown) => {
      // Null is a choice made on purpose (Keep at *Take it off there too?*), said nowhere, as filing does.
      const why = refusalFrom({ error });
      if (why !== null) d.failed({ itemId: child.id, why });
    });
    return;
  }
  const rows = d.held?.children ?? [];
  const own = d.rows.some((row) => row.id === parentId || ancestorIdsOf(rows, parentId).has(row.id));
  if (keys.add && !keys.move) return d.add(child, panelId, at);
  if (own || keys.move) return d.move(child, panelId, at, undefined, undefined, [parentId]);
  d.failed(null);
  d.ask({ item: child, at, from: null, outOf: parentId });
}

/**
 * Filing an Item on a Panel and taking it out of the parents holding it, as one change ("Drag to nest in Panels and
 * the Inbox", issue 1859): what Undo of a drop onto a row sends, and what taking one out beside its parent will
 * ("Take out of <parent>", issue 1877). A drag out sends the same from `ItemList`'s `move`, built there because the
 * entry draws it; keep the two alike. Here rather than in `filing.ts`, which the entry carries. `comingFrom` is the
 * Panel it is picked up from, the one it comes off; absent, it names the Panel it lands on, so it comes off no other
 * (naming none would take it off every Panel).
 */
export function filedLeavingParents(a: {
  workspaceId: string;
  itemId: string;
  panelId: string;
  /** The Panel's whole order with the Item at its place (`orderWithItemAt`). */
  order: string[];
  parents: readonly string[];
  comingFrom?: string | undefined;
}) {
  return {
    name: 'move_item_to_panel' as const,
    payload: {
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      workspaceId: a.workspaceId,
      itemId: a.itemId,
      panelId: a.panelId,
      order: a.order,
      fromPanelIds: [a.comingFrom ?? a.panelId],
      fromParentIds: [...a.parents],
    },
  };
}
