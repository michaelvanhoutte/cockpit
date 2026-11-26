import { selectionNow, type Selection } from './selection';

/**
 * Where keyboard focus goes after a view changes ("Whiteboard: an Item picked on
 * a Panel isn't marked on the whiteboard and opening or closing the board drops
 * the pick: keep it picked and focused across both", issue 2025): to the last
 * picked Item, at its first row or card in reading order.
 *
 * **The deciding is pure**, as `whatTheSwipeMeant` is: which Item, and which of
 * the places it is drawn comes first. Finding the places and focusing one is
 * the thin part below.
 */

/** The Item the last pick was on, which is the one focus follows; null when nothing is picked. */
export function lastPickedItem(selection: Selection): string | null {
  return selection.reachingFrom ?? [...selection.picked].at(-1) ?? null;
}

/** Where something is drawn: its top left corner on screen. */
export interface Place {
  readonly top: number;
  readonly left: number;
}

/** How far apart two tops can be and still be one row of Panels. */
const SAME_ROW = 4;

/** The place that comes first in reading order: rows top to bottom, each left to right. Undefined for none. */
export function firstInReadingOrder<T extends Place>(places: readonly T[]): T | undefined {
  let first: T | undefined;
  for (const place of places) {
    if (!first) first = place;
    else if (place.top < first.top - SAME_ROW || (Math.abs(place.top - first.top) <= SAME_ROW && place.left < first.left)) first = place;
  }
  return first;
}

/**
 * The element of `itemId` that comes first in reading order. A row is placed by
 * the Panel it is in, so the Item on two Panels is on the first of them whatever
 * its rows' own positions; anywhere that is no Panel (a card on a board) it is
 * placed by itself. Not drawn (hidden, collapsed) is not a place.
 */
export function firstDrawnOf(elements: readonly HTMLElement[]): HTMLElement | undefined {
  const places = elements.flatMap((element) => {
    const own = element.getBoundingClientRect();
    if (own.width === 0 && own.height === 0) return [];
    const at = (element.closest('[data-panel-cell]') ?? element).getBoundingClientRect();
    return [{ element, top: at.top, left: at.left }];
  });
  return firstInReadingOrder(places)?.element;
}

/** How many frames to wait for a view to draw what it is to focus. */
const FRAMES_TO_WAIT = 30;

/**
 * Focuses what `find` returns once it is drawn, on the frames after a view
 * changes, and gives up if the person has put focus somewhere of their own by
 * then. Returns what cancels it.
 *
 * **Only from where focus was, or from nowhere**: a press on a control that has
 * since gone (Close, Open) leaves focus on the page, and the button of a
 * list/board switch is where it started. Anywhere else is the person's.
 */
export function focusWhenDrawn(find: () => HTMLElement | null | undefined, onFocused?: (element: HTMLElement) => void): () => void {
  const startedOn = document.activeElement;
  let frames = 0;
  let frame = 0;
  const attempt = () => {
    const now = document.activeElement;
    if (now && now !== startedOn && now !== document.body && now.isConnected) return;
    const target = find();
    if (target) {
      target.focus({ preventScroll: true });
      onFocused?.(target);
      return;
    }
    if (++frames < FRAMES_TO_WAIT) frame = requestAnimationFrame(attempt);
  };
  frame = requestAnimationFrame(attempt);
  return () => cancelAnimationFrame(frame);
}

/**
 * Keyboard focus onto the last picked Item's first row or card inside `within`,
 * scrolled into view only where it is off screen; an Item `within` does not
 * draw leaves focus where it is. `only` narrows the elements to a kind of view
 * (a list's rows, a board's cards). Returns what cancels it.
 */
export function focusLastPicked(scope: string, within: ParentNode, only: (element: HTMLElement) => boolean = () => true): () => void {
  // Nothing picked, nothing to wait for.
  if (lastPickedItem(selectionNow(scope)) === null) return () => {};
  return focusWhenDrawn(
    () => {
      const id = lastPickedItem(selectionNow(scope));
      if (!id) return null;
      const drawn = [...within.querySelectorAll<HTMLElement>('[data-item-row][data-item-id]')].filter((row) => row.dataset.itemId === id && only(row));
      return firstDrawnOf(drawn);
    },
    (row) => row.scrollIntoView?.({ block: 'nearest' }),
  );
}
