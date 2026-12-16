import { useRef, useState, useSyncExternalStore } from 'react';
import { aimGoing } from './panels/goingTo';

/**
 * Land on an Item ("Find an open Item with F and Shift+F, and land on its row",
 * issue 828): the request to bring the screen to one Item's row, made by Find as
 * the highlight moves (`focus` false: scrolled to and outlined for a moment) or
 * as Enter goes to it (`focus` true: keyboard focus on the row, outlined until
 * focus leaves it).
 *
 * **A request outside the column** that makes it, because going to an Item
 * closes the column and may switch Dashboards, unmounting it. The first board
 * that draws the row - a Dashboard's or the Inbox's - takes it, does the
 * landing and settles it. **Held in memory only, never in the address**: a
 * reload or a shared link must not re-focus a row, nor add history.
 *
 * **It goes stale after a couple of seconds.** A row that is never drawn - a slow load, an
 * Item gone meanwhile - must not pull focus from wherever the person has gone
 * since. A new request replaces the one waiting, so the second of two quick
 * Enters is the only one that lands.
 *
 * **A double-click on a result also asks for the form** (`open`): once the row
 * is landed on, it is opened as a double-click on it would, wherever the board
 * that draws it is.
 */
export type LandingPlace =
  | { kind: 'panel'; dashboardId: string; panelId: string }
  | { kind: 'inbox' };

export type LandingRequest = { itemId: string; place: LandingPlace; focus: boolean; open?: boolean; at: number };

/** How long a request waits for its row to be drawn, in milliseconds. */
export const LANDING_WAIT_MS = 2000;

/** How long a row must have stayed drawn before its landing is settled, in milliseconds. */
export const LANDING_STAYS_MS = 400;

let waiting: LandingRequest | null = null;
const listeners = new Set<() => void>();
const announce = () => listeners.forEach((listener) => listener());

export function askToLand(request: Omit<LandingRequest, 'at'>): void {
  waiting = { ...request, at: Date.now() };
  announce();
}

/** Takes the request off, once a board has acted on it. */
export function settleLanding(request: LandingRequest): void {
  if (waiting !== request) return;
  waiting = null;
  announce();
}

/** Drops whatever is waiting: Esc has put the screen back, so there is nothing left to land on. */
export function forgetLanding(): void {
  if (waiting === null) return;
  waiting = null;
  announce();
}

/** Whether the request can still land. */
const isLive = (request: LandingRequest): boolean => Date.now() - request.at <= LANDING_WAIT_MS;

/** The request now waiting, or null where none is or the last one has gone stale. */
export function useLanding(): LandingRequest | null {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => waiting,
    () => null,
  );
  return current && isLive(current) ? current : null;
}

/** The row an Item is drawn as inside `root`, or null where it is not drawn. */
export function rowOf(root: ParentNode | null, itemId: string): HTMLElement | null {
  return root?.querySelector<HTMLElement>('[data-item-id="' + itemId + '"]') ?? null;
}

/** How long a row stays outlined after the screen is brought to it, in milliseconds. */
const LANDED_ROW_MS = 1600;

/** Takes the outline off the row that carries it. */
let unoutline: (() => void) | null = null;

/**
 * Lands on the row: brought into view in the middle of its box and outlined,
 * for a moment; with `focus`, given keyboard focus and outlined until focus
 * leaves it. Only one row is outlined at a time, in the whole window.
 */
export function landOn(row: HTMLElement, focus: boolean): void {
  unoutline?.();
  row.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  // Where going ends: the Dashboard's width changing under it aims again until the Panels have dealt their rows.
  aimGoing(() => {
    const was = row.getBoundingClientRect().top;
    row.scrollIntoView?.({ block: 'center', behavior: 'instant' });
    return Math.abs(row.getBoundingClientRect().top - was) >= 0.5;
  });
  row.setAttribute('data-shown', '');
  const timer = focus ? 0 : window.setTimeout(() => unoutline?.(), LANDED_ROW_MS);
  const off = () => {
    window.clearTimeout(timer);
    row.removeAttribute('data-shown');
    row.removeEventListener('focusout', off);
    unoutline = null;
  };
  unoutline = off;
  if (!focus) return;
  // A row is no tab stop: it takes the focus this once, for the keys that follow.
  row.tabIndex = -1;
  row.focus({ preventScroll: true });
  row.addEventListener('focusout', off);
}

/**
 * The longest the follow-up of a double-click is held back from the screen, in
 * milliseconds: a backstop past any double-click speed a system is set to, since
 * a fresh press or the pointer moving away ends the guard first.
 */
export const DOUBLE_CLICK_GUARD_MS = 2000;

/**
 * Holds back the second half of a double-click whose first click has just made
 * the column hide. The Dashboard widens into the room the column leaves, so the
 * second press, click and double-click would land on whatever row slid under
 * the pointer and open, pick, tick or pick up it. **A capture listener on the
 * document**, since the column and the button clicked are gone or going by then,
 * swallows what the rest of the same series sends: the mouse events of a second
 * or third click (`detail` above 1), and the pointer presses near where the first
 * click was, which carry no click count of their own. Only what the person sends
 * is held back, never the double-click a board dispatches to open a landed row,
 * which carries no click count.
 * **A fresh series ends it**: a press with `detail` 1, the pointer moving away
 * from where the first click was, or the backstop passing, so a click or
 * double-click made elsewhere straight after is untouched.
 * `onDouble` is told of the double-click itself, once, so the caller can act on
 * it in the column's place.
 */
export function guardDoubleClick(at: { x: number; y: number }, onDouble?: () => void): void {
  // One at a time: a new first click ends the guard of the one before it.
  lift?.();
  const mouse = ['mousedown', 'mouseup', 'click', 'dblclick'] as const;
  const pointer = ['pointerdown', 'pointerup', 'pointermove'] as const;
  const hold = (event: MouseEvent) => {
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  const onMouse = (event: MouseEvent) => {
    if (event.type === 'mousedown' && event.detail === 1) {
      lift?.();
      return;
    }
    // A board's own double-click on a landed row carries no click count, and passes.
    if (event.detail < 2) return;
    hold(event);
    if (event.type === 'dblclick') {
      const told = onDouble;
      onDouble = undefined;
      told?.();
    }
  };
  const onPointer = (event: PointerEvent) => {
    const away = Math.abs(event.clientX - at.x) > DOUBLE_CLICK_SLOP_PX || Math.abs(event.clientY - at.y) > DOUBLE_CLICK_SLOP_PX;
    // Moved away, the next press starts a series of its own.
    if (event.type === 'pointermove') {
      if (away) lift?.();
      return;
    }
    if (away || event.button !== 0) return;
    // Not prevented: that would also hold back the mouse events, and with them the press that tells a fresh series.
    event.stopImmediatePropagation();
  };
  mouse.forEach((type) => document.addEventListener(type, onMouse, true));
  pointer.forEach((type) => document.addEventListener(type, onPointer, true));
  const timer = window.setTimeout(() => lift?.(), DOUBLE_CLICK_GUARD_MS);
  lift = () => {
    window.clearTimeout(timer);
    mouse.forEach((type) => document.removeEventListener(type, onMouse, true));
    pointer.forEach((type) => document.removeEventListener(type, onPointer, true));
    lift = null;
  };
}

/** How far from the first click a press still counts as the same series, in pixels. */
const DOUBLE_CLICK_SLOP_PX = 8;

/** Takes the guard on the screen off. */
let lift: (() => void) | null = null;

/** Takes any guard on the screen off, as a test does between cases. */
export function liftDoubleClickGuard(): void {
  lift?.();
}

/**
 * One step of a board's landing, run from an effect that runs on every render:
 * the row now drawn is landed on, and looked at again shortly until it has
 * stayed `LANDING_STAYS_MS`, since a list just switched to redraws its rows as
 * they load and the landing is then made again on the row now there. Returns
 * the effect's cleanup. **Shared by every board, so they settle alike.**
 */
export function useLandingStep(): (request: LandingRequest, row: HTMLElement | null) => () => void {
  const landed = useRef<{ request: LandingRequest; row: HTMLElement; at: number } | null>(null);
  const opened = useRef<LandingRequest | null>(null);
  const [, again] = useState(0);
  return (request, row) => {
    const timer = window.setTimeout(() => again((n) => n + 1), 100);
    const last = landed.current;
    if (!row) return () => window.clearTimeout(timer);
    if (last?.request !== request || last.row !== row) {
      landed.current = { request, row, at: Date.now() };
      landOn(row, request.focus);
      // Once per request: a row redrawn as its list loads is landed on again, not opened again.
      if (request.open && opened.current !== request) {
        opened.current = request;
        row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      }
    } else if (Date.now() - last.at > LANDING_STAYS_MS) {
      window.clearTimeout(timer);
      settleLanding(request);
    }
    return () => window.clearTimeout(timer);
  };
}
