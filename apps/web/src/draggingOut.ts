import { ancestorIdsOf, childIdsOf, itemLabel, panelTakesItems, uuidv7, type ChildRow, type Item, type WorkspaceSnapshot } from '@cockpit/shared';
import { refusalFrom, type CommandArgs } from './api/queries';
import { fetchedChunk, filedOrderOnPanel, orderWithItemAt } from './filing';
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
 * *Take out of <parent>* on a child's row ("Panels and parents: Take out of a parent would leave a moved child nowhere", issue 1877): the
 * child becomes a row again in the list its parent is drawn in, directly under the parent, in one change. Where that
 * list is a Panel it is filed there leaving the parent, and comes off no other Panel; inside a grandparent it is put
 * inside that one leaving the parent; in the Inbox it is only taken out. Its rows on other Dashboards stay. Undo puts
 * it back inside the parent at its old place.
 */
export async function takenOutBeside(d: TakingOut, where: TakeOutWhere, item: Item): Promise<void> {
  try {
    await sendTakeOutBeside(d, where, item);
  } catch (error) {
    // Said in the undo bar, which every row has; null is a choice made on purpose, said nowhere.
    const why = refusalFrom({ error });
    if (why !== null) d.offerToUndo({ what: `“${itemLabel(item)}” was not taken out of ${itemLabel(where.parent)}. ${why}` });
  }
}

interface TakingOut {
  workspaceId: string;
  send: (change: CommandArgs) => Promise<unknown>;
  offerToUndo: (change: Undoable) => void;
  latest: (workspaceId: string) => Promise<WorkspaceSnapshot>;
}
interface TakeOutWhere {
  parent: Item;
  grandparent: Item | undefined;
  panelId: string | null;
  snapshot: WorkspaceSnapshot | undefined;
}

function sendTakeOutBeside(
  d: {
    workspaceId: string;
    send: (change: CommandArgs) => Promise<unknown>;
    offerToUndo: (change: Undoable) => void;
    latest: (workspaceId: string) => Promise<WorkspaceSnapshot>;
  },
  where: TakeOutWhere,
  item: Item,
): Promise<unknown> {
  const { parent, grandparent, panelId, snapshot } = where;
  const rows = snapshot?.children ?? [];
  const what = `“${itemLabel(item)}” taken out of ${itemLabel(parent)}`;
  const wasInside = [{ parentId: parent.id, was: childIdsOf(rows, parent.id) }];
  const putting = { workspaceId: d.workspaceId, send: d.send, latest: d.latest };
  const after = (order: readonly string[]) => {
    const without = order.filter((id) => id !== item.id);
    const at = without.indexOf(parent.id);
    return at < 0 ? null : at + 1;
  };
  if (snapshot && grandparent) {
    const held = childIdsOf(rows, grandparent.id);
    const at = after(held);
    if (at !== null) {
      const alreadyThere = held.includes(item.id);
      const answer = d.send({
        name: 'put_inside',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId: d.workspaceId,
          parentId: grandparent.id,
          childIds: [item.id],
          order: orderWithItemAt(held, item.id, at),
          leaves: [{ itemId: item.id, parentId: parent.id }],
        },
      });
      d.offerToUndo({
        what,
        unlessRefused: answer,
        // Back inside the parent, and out of the grandparent unless it was in it before.
        undo: () =>
          fetchedChunk(() => import('./puttingBack')).then((loaded) =>
            loaded.putBackInParentsAt(putting, item.id, wasInside, alreadyThere ? [] : [grandparent.id]),
          ),
      });
      return answer;
    }
  } else if (snapshot && panelId !== null) {
    const panel = snapshot.panels.find((one) => one.id === panelId);
    const order = filedOrderOnPanel(snapshot.filings, panelId);
    const at = after(order);
    if (panel && panelTakesItems(panel) && at !== null) {
      const before = [...new Set(snapshot.filings.filter((f) => f.itemId === item.id).map((f) => f.panelId))].map((one) => ({
        panelId: one,
        order: filedOrderOnPanel(snapshot.filings, one),
      }));
      const answer = d.send(
        filedLeavingParents({ workspaceId: d.workspaceId, itemId: item.id, panelId, order: orderWithItemAt(order, item.id, at), parents: [parent.id] }),
      );
      d.offerToUndo({
        what,
        unlessRefused: answer,
        // Inside the parent again at its old place first, then off the Panel, or back at its old place there.
        undo: putCardsBackAfter(d.send, d.workspaceId, [answer], () =>
          fetchedChunk(() => import('./puttingBack')).then((loaded) =>
            loaded.putBackAfterDragOut(putting, item.id, { parents: wasInside, panelId, before }),
          ),
        ),
      });
      return answer;
    }
  }
  // A parent in the Inbox, or one this copy does not draw in a list it can place the child in.
  return takeOutOffering(d, parent, item);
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
 * ("Panels and parents: Take out of a parent would leave a moved child nowhere", issue 1877). A drag out sends the same from `ItemList`'s `move`, built there because the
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
