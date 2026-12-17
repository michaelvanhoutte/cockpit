import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { Item } from '@cockpit/shared';
import { isTypedInto } from './inboxCollapsed';

/**
 * The rows picked out of a list to be acted on together ("Select several items,
 * and file them all in one go", issue 169).
 *
 * **The deciding is here, and pure**, the way `whatTheSwipeMeant` is: what a
 * click on a tick means has cases - a plain click, one holding shift, a shift
 * with nothing to reach back to - and a decision kept out of the handler is one
 * that can be proved without a rendered list.
 *
 * **What the lists no longer show is not selected**, and that takes both
 * halves. `pickedInTheList` intersects with the rows in front of you, which is
 * what the ticks read; and the selection drops a row as it goes (`afterPruning`),
 * which is what stops one coming *back* still ticked - a row moved out from its
 * own menu and then put back by an undo used to return already picked.
 */

export interface Selection {
  /**
   * The items picked out, by id.
   *
   * Only rows the lists of its scope still show: one is dropped as it leaves,
   * so this never carries an id back into view.
   */
  readonly picked: ReadonlySet<string>;
  /**
   * The last row picked on its own, which a shift-click reaches back to.
   *
   * Null when there is nothing to reach back to - before the first click, and
   * after a row is unpicked - and a shift-click then picks that one row rather
   * than doing nothing, because a range with one end is a click.
   */
  readonly reachingFrom: string | null;
}

export const NOTHING_PICKED: Selection = { picked: new Set(), reachingFrom: null };

/**
 * The selection after a tick is clicked.
 *
 * **A shift-click adds the span and never takes one away.** Reaching from one
 * row to another says "these as well"; making it a toggle would mean a range
 * that unpicked half of what it crossed, which is not what the gesture is for.
 */
export function afterClicking(
  ids: readonly string[],
  selection: Selection,
  id: string,
  withShift: boolean,
): Selection {
  const from = withShift ? selection.reachingFrom : null;
  const reachingTo = ids.indexOf(id);
  const reachingBack = from === null ? -1 : ids.indexOf(from);
  // A row that has left the list since it was picked cannot be reached back to,
  // so the shift means what a plain click means rather than a span with one end
  // missing.
  if (reachingBack !== -1 && reachingTo !== -1) {
    const span = ids.slice(
      Math.min(reachingBack, reachingTo),
      Math.max(reachingBack, reachingTo) + 1,
    );
    return { picked: new Set([...selection.picked, ...span]), reachingFrom: selection.reachingFrom };
  }

  const picked = new Set(selection.picked);
  // **Only a plain click puts one back.** A shift-click with nothing to reach
  // back to means this row, which is a range of one - so it adds, the way every
  // other shift-click does. Toggling here instead let a shift-click that found
  // no anchor take a row *out*: pick two, put the second back (which is what
  // empties the anchor), then shift-click the first, and the selection was
  // gone.
  if (picked.has(id) && !withShift) picked.delete(id);
  else picked.add(id);
  // Unpicking leaves nothing to reach back from: the next shift-click means
  // this row alone, which is what a range whose anchor was just taken away is.
  return { picked, reachingFrom: picked.has(id) ? id : null };
}

/**
 * How many picked rows make a selection several ("Pick a row with a plain
 * click, and keep a single pick's own actions", issue 1236): the bar appears,
 * and every row's own menu, swipe, ✓ and keys step aside. With a pointer one
 * picked row is only highlighted. **On a touch device it is one**, unchanged:
 * a long press has no click to pick with, and the bar is how a phone sees a
 * selection has started.
 */
export const SEVERAL = 2;

/** The question "is the pointer a finger", asked of the browser. */
export const COARSE_POINTER = '(pointer: coarse)';

export const severalFor = (coarse: boolean) => (coarse ? 1 : SEVERAL);

function theCoarseQuestion(): MediaQueryList | null {
  try {
    return globalThis.matchMedia?.(COARSE_POINTER) ?? null;
  } catch {
    return null;
  }
}

/** Whether the pointer is a finger, watched so a device that changes its pointer is answered. */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    (announce) => {
      const question = theCoarseQuestion();
      question?.addEventListener('change', announce);
      return () => question?.removeEventListener('change', announce);
    },
    () => theCoarseQuestion()?.matches ?? false,
    () => false,
  );
}

/** How many picked rows are several here. */
export function useSeveral(): number {
  return severalFor(useCoarsePointer());
}

/**
 * Whether the bar is drawn: from `several` picked rows, and for one only while it has
 * a refusal to say - a filing that stopped part way leaves what did not move
 * picked, and the line saying why is the bar's.
 */
export function showsABar(
  count: number,
  refusals: readonly (string | null | false | undefined)[],
  several = SEVERAL,
  /** A run is going: its Items are already drawn gone, and the bar counts it to the end. */
  running = false,
): boolean {
  return running || count >= several || (count > 0 && refusals.some(Boolean));
}

/** The selection a plain click leaves: this row alone, and what a shift-click reaches back to. */
export function afterPickingAlone(selection: Selection, id: string): Selection {
  if (selection.picked.size === 1 && selection.picked.has(id) && selection.reachingFrom === id) return selection;
  return { picked: new Set([id]), reachingFrom: id };
}

/** The picked rows the list actually shows, in the order it shows them. */
export function pickedInTheList(selection: Selection, items: readonly Item[]): Item[] {
  return items.filter((item) => selection.picked.has(item.id));
}

/**
 * Where a selection is held: one scope at a time, and the selection in it
 * ("Select across every panel of a dashboard", issue 863).
 *
 * **A scope is the open Dashboard, or one Workspace's Inbox** - never a single
 * list - so every Panel of a Dashboard picks into the same set, and an Item
 * shown on two of them is ticked on both and counted once.
 */
export interface Held {
  readonly scope: string | null;
  readonly selection: Selection;
}

export const NOTHING_HELD: Held = { scope: null, selection: NOTHING_PICKED };

export const dashboardScope = (dashboardId: string) => `dashboard:${dashboardId}`;
export const inboxScope = (workspaceId: string) => `inbox:${workspaceId}`;

/** The Dashboard a scope is the selection of, or null for the Inbox's. */
export function dashboardOfScope(scope: string): string | null {
  return scope.startsWith('dashboard:') ? scope.slice('dashboard:'.length) : null;
}

/** What `scope` holds: nothing, unless it is the scope the selection is in. */
export function selectionIn(held: Held, scope: string): Selection {
  return held.scope === scope ? held.selection : NOTHING_PICKED;
}

/**
 * The selection after `scope` changes what it holds.
 *
 * **Starting a selection in another scope ends the one held**, which is how the
 * Inbox and a Dashboard take turns. **Housekeeping never starts one**: an update
 * from a scope that holds nothing which leaves nothing - the Inbox's list
 * dropping rows it no longer shows, say - is not a selection to take over with,
 * and an Inbox refresh once emptied a Dashboard's that way.
 */
export function afterUpdating(
  held: Held,
  scope: string,
  update: (was: Selection) => Selection,
): Held {
  const was = selectionIn(held, scope);
  const next = update(was);
  if (next === was) return held;
  // Nothing left is nothing held, so the next pick starts afresh.
  if (next.picked.size === 0) return held.scope === scope ? NOTHING_HELD : held;
  return { scope, selection: next };
}

/** The selection after `scope` is over; any scope's, when none is named. */
export function afterEnding(held: Held, scope?: string): Held {
  return scope === undefined || held.scope === scope ? NOTHING_HELD : held;
}

/** What `scope` holds, less every id no list of it shows now. */
export function afterPruning(held: Held, scope: string, shown: ReadonlySet<string>): Held {
  return afterUpdating(held, scope, (was) => {
    if ([...was.picked].every((id) => shown.has(id))) return was;
    return {
      picked: new Set([...was.picked].filter((id) => shown.has(id))),
      // The row a shift-click reaches back to has to be one of these too.
      reachingFrom: was.reachingFrom && shown.has(was.reachingFrom) ? was.reachingFrom : null,
    };
  });
}

/** Every id added to what `scope` holds, which keeps its anchor. */
export function afterPickingAll(held: Held, scope: string, ids: Iterable<string>): Held {
  return afterUpdating(held, scope, (was) => {
    const picked = new Set([...was.picked, ...ids]);
    return picked.size === was.picked.size ? was : { picked, reachingFrom: was.reachingFrom };
  });
}

/** The rows a list of some scope shows now. */
export interface ShownRows {
  readonly scope: string;
  readonly ids: readonly string[];
  /** Mounted but not on screen, as a collapsed Panel is. */
  readonly hidden?: boolean;
}

/** Every distinct id the lists of `scope` show between them. */
export function shownIn(
  lists: Iterable<ShownRows>,
  scope: string,
  onScreenOnly = false,
): Set<string> {
  const shown = new Set<string>();
  for (const list of lists)
    if (list.scope === scope && !(onScreenOnly && list.hidden)) for (const id of list.ids) shown.add(id);
  return shown;
}

// ---------------------------------------------------------------------------
// The one held selection of this tab, and the lists reporting what they show.
//
// Module-level rather than a context, for the reason `undo.tsx` keeps one: the
// lists are drawn by a board that knows nothing about selecting, and the bar,
// the menus and the Inbox are siblings of it. The tab is the whole of its life
// - a reload holds nothing.
// ---------------------------------------------------------------------------

let held: Held = NOTHING_HELD;
/**
 * The scope whose Dashboard is being left by the very drag that carries its
 * selection ("Keep a dragged selection across the Dashboard switch its drag
 * makes", issue 1218): leaving it does not end the selection. Set by
 * `carryAcrossSwitch` (itemInTheAir.ts), which also ends the selection when the
 * drag does; it lapses on its own once anything else is held.
 */
let keptAcrossSwitch: string | null = null;
export function keepAcrossSwitch(scope: string | null) {
  keptAcrossSwitch = scope;
}
/**
 * Items whose dismissal from the selection bar has not been answered yet
 * ("Selection: picked Items can be moved and edited but not dismissed - add
 * Dismiss to the selection bar, asking first", issue 1819). They are drawn gone
 * at once, so no list shows them, and pruning must not take them out of the
 * selection meanwhile: one the server refuses is still picked when it is drawn
 * back. It lasts only while a change is unanswered, and the caller ends it.
 */
const unanswered = new Set<string>();
export function keepWhileUnanswered(ids: Iterable<string>) {
  for (const id of ids) unanswered.add(id);
}
export function stopKeeping(ids: Iterable<string>) {
  for (const id of ids) unanswered.delete(id);
}
const heldListeners = new Set<() => void>();
const set = (next: Held) => {
  if (next === held) return;
  if (keptAcrossSwitch !== null && next.scope !== keptAcrossSwitch) keptAcrossSwitch = null;
  held = next;
  for (const listener of heldListeners) listener();
};
const subscribeToHeld = (listener: () => void) => {
  heldListeners.add(listener);
  return () => {
    heldListeners.delete(listener);
  };
};

/** The selection `scope` holds, and re-reads as it changes. */
export function useSelection(scope: string): Selection {
  return selectionIn(
    useSyncExternalStore(subscribeToHeld, () => held),
    scope,
  );
}

/** What `scope` holds right now, read outside a render - by a drop, which acts on what is held when it lands. */
export function pickedNow(scope: string): ReadonlySet<string> {
  return selectionIn(held, scope).picked;
}

/** The scope that holds `id` picked right now, or null: where a row about to be dragged away is picked. */
export function scopeHolding(id: string): string | null {
  return held.scope !== null && held.selection.picked.has(id) ? held.scope : null;
}

/**
 * The scope a row let go on `panelId` (null: the Inbox) is picked in: its Dashboard's, or the Workspace's Inbox. Null where
 * the Panel is not known to this copy, which picks nothing.
 */
export function scopeWhereItLands(
  panels: readonly { id: string; dashboardId: string }[],
  panelId: string | null,
  workspaceId: string,
): string | null {
  if (panelId === null) return inboxScope(workspaceId);
  const panel = panels.find((one) => one.id === panelId);
  return panel ? dashboardScope(panel.dashboardId) : null;
}

/**
 * A row let go and filed is picked alone where it lands, in that list's selection ("Pick the row you drag, and keep it
 * picked where it lands", issue 2030). Set by the drop itself, once the filing has taken the row out of the list it
 * left, not on a timer: the lists of the scope it lands in have not drawn it yet, so it is kept from pruning until the
 * filing is answered. **Picked again even in the selection it was picked in**, since a filing that goes through `fileOnto` takes a row out of the selection it leaves, and **a refusal puts the pick back where it was** (`wasIn`), where the row is drawn again.
 */
export function pickWhereItLands(id: string, wasIn: string | null, landedIn: string | null, answered: Promise<unknown>): void {
  if (landedIn === null) return;
  keepWhileUnanswered([id]);
  pickAlone(landedIn, id);
  const answeredNow = () => stopKeeping([id]);
  answered.then(answeredNow, () => {
    answeredNow();
    if (wasIn !== null) pickAlone(wasIn, id);
  });
}

/** The whole selection `scope` holds right now, read outside a render - by the Dashboard holding a row in place as its width changes. */
export function selectionNow(scope: string): Selection {
  return selectionIn(held, scope);
}

/** Changes what `scope` holds; see `afterUpdating`. */
export function updateSelection(scope: string, update: (was: Selection) => Selection) {
  set(afterUpdating(held, scope, update));
}

/** A plain click, or J / K in the Inbox: `id` alone is what `scope` holds, ending any other scope's. */
export function pickAlone(scope: string, id: string) {
  updateSelection(scope, (was) => afterPickingAlone(was, id));
}

/**
 * Ends the selection on Escape, and on a pointer click on empty space - anywhere that
 * is not a row, a control, a menu or window, the form docked beside the
 * lists, the selection bar or something drawn on the whiteboard - however many rows it
 * holds. Mounted once, by the shell.
 *
 * **Escape is claimed by whatever acts on it first.** The handlers that abandon a drag,
 * leave a whiteboard tool or close a whiteboard menu listen on `window`, which
 * is reached after `document`, and mark the key with `preventDefault` when they act.
 * So this listener runs last on `window`: a capture listener there (first of all) adds the
 * bubble listener for this one key press, which puts it after every listener already on `window`.
 * A field's own Escape stops at React's root and never reaches it.
 */
export function useEndingTheSelection() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !isTypedInto(event.target)) endSelection();
    };
    const lastOnWindow = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      window.removeEventListener('keydown', onKey);
      window.addEventListener('keydown', onKey);
    };
    // The press a click belongs to: where it went down, whether on a control, and whether a menu or window was open. A press that began on a control is not a click on empty space even when the browser delivers its click elsewhere (a menu opening on the press covers the page); nor is the press that closes a menu or window by landing outside it, nor the click that ends a drag (the whiteboard's Shift-drag rectangle).
    let down: { x: number; y: number; ignored: boolean } | null = null;
    const onDown = (event: PointerEvent) => {
      down = {
        x: event.clientX,
        y: event.clientY,
        ignored:
          (event.target instanceof Element && !!event.target.closest(NOT_EMPTY_SPACE)) ||
          document.querySelector(OPEN_LAYER) !== null,
      };
    };
    const forgetThePress = () => {
      down = null;
    };
    const onClick = (event: MouseEvent) => {
      const wentDown = down;
      down = null;
      // A click with no detail is the keyboard's, and has no press to compare with.
      if (wentDown && event.detail !== 0 && (wentDown.ignored || Math.hypot(event.clientX - wentDown.x, event.clientY - wentDown.y) > DRAG_PIXELS)) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.isConnected) return;
      // A phone's tap keeps the meaning it had: only a pointer ends a selection this way.
      if ((event as PointerEvent).pointerType === 'touch') return;
      if (target.closest(NOT_EMPTY_SPACE)) return;
      endSelection();
    };
    window.addEventListener('keydown', lastOnWindow, true);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointercancel', forgetThePress, true);
    document.addEventListener('dragstart', forgetThePress, true);
    document.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('keydown', lastOnWindow, true);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointercancel', forgetThePress, true);
      document.removeEventListener('dragstart', forgetThePress, true);
      document.removeEventListener('click', onClick);
    };
  }, []);
}

/** Where a click is not on empty space: a row, a link, button or field, a menu or window, the status line, the selection bar, what is drawn on the whiteboard (cards, boxes, links and free lines with their labels), the whiteboard's still picture on the Dashboard and the assistant, which is asked about what is picked. */
const NOT_EMPTY_SPACE =
  'li[data-item-row], a, button, input, textarea, select, [contenteditable], [role="menu"], [role="dialog"], [role="alertdialog"], [role="status"], [data-selection-bar], .react-flow__node, .react-flow__edge, .react-flow__edgelabel-renderer, [data-free-line], [data-line-label], [data-whiteboard-picture], [data-assistant]';

/** A menu or window that closes on a press outside it. The docked form is a dialog that stays open beside the lists, so it is not one. */
const OPEN_LAYER = '[role="menu"], [role="dialog"]:not([data-docked-form]), [role="alertdialog"]';

/** How far the pointer may move between going down and the click for it to still be a click and not the end of a drag. */
const DRAG_PIXELS = 4;

/** Ends `scope`'s selection - or whichever is held, when none is named. */
export function endSelection(scope?: string) {
  set(afterEnding(held, scope));
}

/** Takes ids out of what `scope` holds, as an Item the bar dismissed leaves it. */
export function dropFromSelection(scope: string, ids: Iterable<string>) {
  const going = new Set(ids);
  // Pruning to everything else held, which is what it already does for an anchor that does not survive.
  const staying = new Set([...pickedNow(scope)].filter((id) => !going.has(id)));
  set(afterPruning(held, scope, staying));
}

/** Adds ids to what `scope` holds. */
export function pickAll(scope: string, ids: Iterable<string>) {
  set(afterPickingAll(held, scope, ids));
}

const lists = new Map<symbol, ShownRows>();
const sameReport = (a: ShownRows, b: ShownRows) =>
  a.scope === b.scope &&
  !!a.hidden === !!b.hidden &&
  a.ids.length === b.ids.length &&
  a.ids.every((id, at) => id === b.ids[at]);
const listsListeners = new Set<() => void>();
const listsChanged = () => {
  for (const listener of listsListeners) listener();
};

/**
 * Says what this list shows, for as long as it is on screen. A Dashboard's
 * Panels each report here, and `shownOn` is what they show between them.
 */
export function useShowing(scope: string, ids: readonly string[], hidden = false) {
  const key = useRef(Symbol('list')).current;
  useEffect(() => {
    const was = lists.get(key);
    lists.set(key, { scope, ids, hidden });
    // A board redraws its lists with the same rows far more often than with
    // different ones, and each report would otherwise wake the pruning.
    if (was && sameReport(was, { scope, ids, hidden })) return;
    listsChanged();
  }, [key, scope, ids, hidden]);
  useEffect(
    () => () => {
      lists.delete(key);
      listsChanged();
    },
    [key],
  );
}

/**
 * The Items in the order `scope`'s lists show them, as they are right now: read
 * when a run starts, never while drawing, since the lists report from effects.
 * Any not shown go last, in the order given.
 */
export function inShownOrder(scope: string, items: readonly Item[]): Item[] {
  const at = new Map([...shownOn(scope)].map((id, index) => [id, index]));
  return [...items].sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity));
}

/** The distinct ids the lists show for `scope` right now; `onScreenOnly` leaves out a collapsed Panel's. */
export function shownOn(scope: string, onScreenOnly = false): Set<string> {
  return shownIn(lists.values(), scope, onScreenOnly);
}

/**
 * Whether a scope's selection ends once the views holding it have settled after
 * one left ("Whiteboard: an Item picked on a Panel isn't marked on the whiteboard and opening or
 * closing the board drops the pick", issue 2025).
 *
 * **It ends only when no view of its Dashboard holds it**: the Panels and the
 * opened whiteboard each hold it while on screen, so opening or closing a board
 * swaps one holder for the other and the pick stays, where leaving for another
 * Dashboard or Workspace leaves none. A drag that carries the pick to the next
 * Dashboard keeps it for the drop, as it always has.
 */
export function endsWhenViewsHaveSettled(holding: number, carriedByItsOwnDrag: boolean): boolean {
  return holding === 0 && !carriedByItsOwnDrag;
}

/** How many views hold each scope now. */
const holders = new Map<string, number>();

/**
 * Keeps what `scope` holds to what its lists show, and ends it when `scope` does.
 * Null for a list that is not the one to do it.
 *
 * **Against every list of the scope at once, after they have all reported.**
 * Each list reports from its own effect, one after the other: pruning as each
 * did would see a row that moved from one Panel to another as gone from the
 * first before the second had said it was there, and drop it. So the pruning
 * waits for the end of the turn the reports were made in.
 */
export function useHeldTo(scope: string | null) {
  useEffect(() => {
    if (scope === null) return;
    holders.set(scope, (holders.get(scope) ?? 0) + 1);
    let waiting = false;
    const prune = () => {
      if (waiting) return;
      waiting = true;
      queueMicrotask(() => {
        waiting = false;
        // Its lists are leaving with the Dashboard, so they show nothing: not
        // a reason to let go of rows the drag is still carrying.
        if (keptAcrossSwitch === scope) return;
        set(afterPruning(held, scope, new Set([...shownOn(scope), ...unanswered])));
      });
    };
    listsListeners.add(prune);
    return () => {
      listsListeners.delete(prune);
      holders.set(scope, (holders.get(scope) ?? 1) - 1);
      // Leaving the Dashboard - for another, or for another Workspace - is the
      // end of its selection, unless its own drag made the switch. A view
      // arriving in the same switch (the opened whiteboard, or the Panels again)
      // mounts after this one has left, so who holds it is asked once they have.
      const carried = keptAcrossSwitch === scope;
      setTimeout(() => {
        if (endsWhenViewsHaveSettled(holders.get(scope) ?? 0, carried)) endSelection(scope);
      }, 0);
    };
  }, [scope]);
}
