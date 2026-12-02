import { stillOpen, type ChildRow, type Item } from '@cockpit/shared';
import { ITEM_BEING_DRAGGED } from './dropAt';
import { itemInTheAir, landItem, panelLiftedFrom, parentLiftedFrom, selectionCarried } from './itemInTheAir';
import { aimAfter, isArmed, refusesNesting, whereOnARow, type Aim } from './nestingAim';
import type { AmongChildren } from './nesting';
import type { LetGo } from './rowDrop';
import { dropEntries } from './rowDropMenu';
import { pickedNow } from './selection';

/**
 * The drag over and the drop onto a row's middle half ("Drag to nest in Panels
 * and the Inbox", issue 1857), fetched as a list mounts rather than carried in
 * the initial bundle (`useNestingDrop`). What the drop then comes to is
 * fetched with the first drag that reaches a row's middle half.
 */

export interface Over {
  list: HTMLElement | null;
  inColumns: boolean;
  children: readonly ChildRow[];
  /** The Workspace's Items, which say what a drop on a row could ask. */
  items: readonly Item[];
}

let preparing: Promise<unknown> | null = null;
const prepare = () =>
  (preparing ??= Promise.all([import('./components/RowDropOutcome'), import('./childrenDrawnAhead')]).catch(() => {}));

/** The row the pointer is resting on, shared by every list the drag crosses: a list a row is not in leaves it alone. */
let aim: Aim | null = null;
// Each drag starts with no rest counted, so one cancelled with Escape leaves nothing to the next.
if (typeof document !== 'undefined') document.addEventListener('dragstart', () => (aim = null), true);

/** The row of this list under the pointer, never one of a list unfolded inside it, and whether it is on its middle half. */
function rowUnder(event: React.DragEvent, at: Over): string | null {
  const row = (event.target as Element | null)?.closest?.<HTMLElement>('[data-item-row]');
  const rows = at.list;
  if (!row || !rows || !rows.contains(row) || !row.dataset.itemId) return null;
  const nested = row.closest('[data-child-rows]');
  if (nested && rows.contains(nested)) return null;
  return whereOnARow(row.getBoundingClientRect(), event.clientX, event.clientY, at.inColumns) === 'inside' ? row.dataset.itemId : null;
}

/**
 * Said on `dragover`: undefined where the pointer is not on a row's middle
 * half, which the list then answers as it always has; otherwise this list
 * answers alone, with the row it would go inside, or null where it may not.
 */
export function overARow(event: React.DragEvent, at: Over): string | null | undefined {
  const under = rowUnder(event, at);
  // The wait is counted from the events themselves: the browser repeats `dragover` while the pointer is still.
  aim = aimAfter(aim, under, performance.now());
  const target = isArmed(aim, under, performance.now()) ? under : null;
  if (!target) return undefined;
  void prepare();
  event.stopPropagation();
  const selection = selectionCarried();
  const one = itemInTheAir();
  // Onto itself or anything inside it, the pointer says no: no `preventDefault`.
  const ids = selection ? selection.ids : one ? [one] : [];
  if (refusesNesting(ids, target, at.children)) return null;
  // Where neither Child of nor Merge into may be asked, the row is never armed.
  const byId = new Map(at.items.map((item) => [item.id, item]));
  const into = byId.get(target);
  const carried = ids.flatMap((id) => {
    const item = byId.get(id);
    return item && stillOpen(item) ? [item] : [];
  });
  if (!into || dropEntries({ carried, target: into, rows: at.children }).length === 0) return null;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  return target;
}

/** What a drop read while it was still one: what is carried, where it was picked up and the keys held. */
function readDrop(
  event: React.DragEvent,
  target: string,
  at: { panelId: string | null; heldBy: string | null },
  among: AmongChildren | undefined,
): LetGo | null {
  const itemId = event.dataTransfer.getData(ITEM_BEING_DRAGGED);
  if (!itemId) return null;
  // Read before the drop ends the drag: what is still picked when let go, not what was picked up.
  const selection = selectionCarried();
  const carrying = selection?.ids.includes(itemId) ? selection : null;
  const picked = carrying ? pickedNow(carrying.scope) : null;
  const letGo: LetGo = {
    carried: carrying ? carrying.ids.filter((id) => picked!.has(id)) : [itemId],
    scope: carrying?.scope ?? null,
    target,
    among,
    from: { parentId: parentLiftedFrom(itemId), panelId: panelLiftedFrom(itemId) },
    at: { x: event.clientX, y: event.clientY },
    keys: { move: event.shiftKey, add: event.ctrlKey || event.altKey },
    list: { panelId: at.panelId, heldBy: at.heldBy },
  };
  landItem();
  return letGo;
}

/** Said on `drop`: what it read while it was a drop onto a row's middle half, or null where it was not one. */
export function dropOnARow(
  event: React.DragEvent,
  at: Over & { panelId: string | null; heldBy: string | null },
): LetGo | null {
  // The same answer the outline was drawn from, as of the last `dragover` that drew it rather than the drop's own
  // time, which a browser repeating slowly can put past the rest: a row not yet shown as armed is the list's drop.
  const under = rowUnder(event, at);
  const target = aim && isArmed(aim, under, aim.seen) ? under : null;
  aim = null;
  return target ? readDrop(event, target, at, undefined) : null;
}

/**
 * Said on `drop` in a parent's list, off the middle half of any row ("Drag to nest: drag children to reorder them",
 * issue 1858): what it read while it was a drop between its children, which `among` places.
 */
export function dropAmongChildren(
  event: React.DragEvent,
  at: { panelId: string | null; heldBy: string; among: AmongChildren },
): LetGo | null {
  return readDrop(event, at.heldBy, at, at.among);
}
